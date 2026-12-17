import { randomUUID } from "node:crypto";

import {
  MathRecognitionError,
  type MathRecognitionProvider,
} from "@shared/ports/math-recognition";

import { kindsWhere, SCAN_KIND_TRAITS } from "@modules/scan/domain/proposal";
import { buildLines } from "@modules/scan/domain/page";
import { chunkBoxes, textInside, type ChunkLine } from "@modules/scan/domain/recognition-chunks";
import {
  chunkAgrees,
  driftDiagnostic,
  keepsModel,
  layerLatex,
  recognitionDrift,
  withoutInventedTail,
} from "@modules/scan/domain/recognition-drift";
import { isBoxGroup, reconcileBoxReadings } from "@modules/scan/domain/box-reading";
import { fillTemplate } from "@modules/scan/domain/resolution-latex";
import type { MathResult, ScanItem } from "@modules/scan/domain/scan-item";

import type { NormalizedBox } from "@/shared/geometry/normalized-box";

import { BlankRegionError, type OpenedPdf } from "./pdf-document";
import { visionPromptFor } from "../domain/vision-prompts";
import type { MathPass, PassThermal } from "./run-scan";

/**
 * O reconhecimento matemático sob medida (Fase 6 do prompt 03, §22, §23, D52).
 *
 * O mesmo `MathRecognitionProvider` da captura — nenhum mecanismo paralelo. Vai ao modelo só o
 * item cuja camada de texto não representa a matemática (`needsMath`), ou todos quando a pessoa
 * pede; e vai **por âncora**: um exercício que vira a página são duas imagens, reconhecidas em
 * ordem e juntadas, nunca um recorte gigante atravessando as duas.
 *
 * Item e subitem ficam de fora: o exercício que os contém já os reconhece inteiros.
 */

const RECOGNIZED_KINDS = kindsWhere((traits) => traits.recognizesMath);
const DPI = 200;

/** A resolução mínima e a máxima que o perfil pode pedir: fora disso é erro do perfil, e vale a de sempre. */
const MIN_VISION_DPI = 72;
const MAX_VISION_DPI = 1200;

/**
 * A resolução em que a visão lê o item: a que o perfil pediu (`metadata.visionDpi`), ou a de sempre (200).
 *
 * A *Geometría* é um escaneado de 108 × 160 pt: a 200 dpi a página tem 300 px de largura, abaixo do que o
 * modelo lê; o perfil pede 600 (a resolução nativa), e só ele. Os outros perfis não declaram nada e ficam a 200.
 */
export function visionDpiOf(item: Pick<ScanItem, "metadata">): number {
  const asked = item.metadata["visionDpi"];
  return typeof asked === "number" && Number.isFinite(asked) && asked >= MIN_VISION_DPI && asked <= MAX_VISION_DPI ? Math.round(asked) : DPI;
}

/** A altura máxima de um pedaço, na fração da página: umas oito linhas do corpo do livro. */
const MAX_CHUNK_HEIGHT = 0.12;

/** As linhas de texto da página, na fração da página: é entre elas que o recorte se corta. */
async function linesOf(pdf: OpenedPdf, pageNumber: number): Promise<ChunkLine[]> {
  const page = buildLines(await pdf.readPage(pageNumber));
  return page.lines.map((line) => ({
    y0: line.y0 / page.height,
    y1: line.y1 / page.height,
    x0: line.x0 / page.width,
    x1: line.x1 / page.width,
    text: line.text,
  }));
}

/** As linhas de uma página, pedidas pelo número. */
export type LinesOf = (pageNumber: number) => Promise<ChunkLine[]>;

/** Quantas páginas o cache de linhas guarda: a atual e a anterior (o exercício que vira a página). */
const LINES_CACHE_PAGES = 2;

/**
 * As linhas por página, lidas **uma vez** durante a passada.
 *
 * Ler a página (operadores, texto e desenhos) para cada item repetia o mesmo trabalho dezenas de
 * vezes por página; os itens chegam em ordem de página, então guardar as últimas duas basta e a
 * memória não cresce com o livro.
 */
export function cachedLinesOf(pdf: OpenedPdf, pages: number = LINES_CACHE_PAGES): LinesOf {
  const cache = new Map<number, Promise<ChunkLine[]>>();
  return (pageNumber) => {
    const known = cache.get(pageNumber);
    if (known) return known;
    const lines = linesOf(pdf, pageNumber);
    // Falha não fica guardada: o próximo item tenta de novo.
    lines.catch(() => cache.delete(pageNumber));
    cache.set(pageNumber, lines);
    while (cache.size > pages) cache.delete(cache.keys().next().value!);
    return lines;
  };
}

/** Espaço de sobra: metade da altura típica de uma linha — mais que a entrelinha de um parágrafo. */
function minGapOf(lines: readonly ChunkLine[]): number {
  const heights = lines.map((line) => line.y1 - line.y0).sort((a, b) => a - b);
  return (heights[Math.floor(heights.length / 2)] ?? 0.012) * 0.5;
}

/** O pedaço tem alguma linha da camada de texto — mascarada ou não. */
const hasLayer = (chunk: NormalizedBox, lines: readonly ChunkLine[]): boolean =>
  lines.some((line) => {
    const y = (line.y0 + line.y1) / 2;
    return y >= chunk.y && y <= chunk.y + chunk.height;
  });

/**
 * A máscara sem as linhas de texto que só encostam na figura (D78): a linha cujo meio está fora
 * da figura é do texto, e não rótulo dela. No exercício 54 do vol. 1, a máscara do diagrama de
 * Venn ao lado apagava o fim de "representados abaixo, e sabendo que".
 */
function carve(masks: readonly NormalizedBox[], lines: readonly ChunkLine[]): NormalizedBox[] {
  return masks.flatMap((mask) => {
    const inside = (x: number, y: number) => x >= mask.x && x <= mask.x + mask.width && y >= mask.y && y <= mask.y + mask.height;
    const kept = lines.filter((line) => {
      const touches = line.y0 < mask.y + mask.height && line.y1 > mask.y && (line.x0 ?? 0) < mask.x + mask.width && (line.x1 ?? 1) > mask.x;
      return touches && !inside(((line.x0 ?? 0) + (line.x1 ?? 1)) / 2, (line.y0 + line.y1) / 2);
    });
    // O que sobra da máscara entre as faixas dessas linhas.
    let pieces: NormalizedBox[] = [mask];
    for (const line of kept) {
      pieces = pieces.flatMap((piece) => {
        const top = piece.y;
        const bottom = piece.y + piece.height;
        if (line.y1 <= top || line.y0 >= bottom) return [piece];
        return [
          ...(line.y0 > top ? [{ ...piece, height: line.y0 - top }] : []),
          ...(line.y1 < bottom ? [{ ...piece, y: line.y1, height: bottom - line.y1 }] : []),
        ];
      });
    }
    return pieces;
  });
}

const overlaps = (a: NormalizedBox, b: NormalizedBox): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * As figuras que saem do recorte de um item (D78): as que são itens próprios, e não o próprio item.
 * O recorte do texto cobre do começo à próxima fronteira, e a tabela-verdade no meio dele era
 * transcrita duas vezes — no texto e na figura.
 */
const figuresAround = (item: ScanItem, all: readonly ScanItem[]): ScanItem[] =>
  all.filter((other) => other.kind === "FIGURE" && other.key !== item.key && other.reviewState !== "REJECTED");

/**
 * O diagnóstico depois do reconhecimento: o que o perfil disse, e — quando o modelo diverge do PDF
 * nos números — o porquê de conferir (D78). Reconhecer de novo sem divergência tira o aviso.
 * A tabela fica de fora: as células dela já vêm da camada de texto.
 */
function diagnosticAfter(item: ScanItem, latex: string): ScanItem["diagnostic"] {
  const previous = item.diagnostic?.reasons.some((reason) => reason.startsWith(DRIFT)) ? null : item.diagnostic;
  const drift = item.kind === "FIGURE" ? null : recognitionDrift(item.text, latex);
  if (drift === null) return previous;
  const found = driftDiagnostic(drift);
  return previous === null || previous.status === "complete"
    ? found
    : { ...previous, reasons: [...previous.reasons, ...found.reasons], facts: { ...previous.facts, ...found.facts } };
}
const DRIFT = "o reconhecimento difere do PDF";

/** A figura que é tabela (D78): o reconhecimento preenche só a célula que a camada de texto não lê. */
const isTable = (item: ScanItem): boolean => item.kind === "FIGURE" && Array.isArray(item.metadata["tableRows"]);

export async function recognizeItem(
  recognizer: MathRecognitionProvider,
  pdf: OpenedPdf,
  item: Pick<ScanItem, "regions">,
  now: () => Date = () => new Date(),
  figures: readonly Pick<ScanItem, "regions">[] = [],
  linesFor: LinesOf = (pageNumber) => linesOf(pdf, pageNumber),
  prompt?: string,
  dpi: number = DPI,
  visionIsSource = false,
): Promise<MathResult> {
  if (prompt !== undefined) return recognizeWhole(recognizer, pdf, item, now, prompt, dpi);
  const parts: MathResult[] = [];
  const pageLines = new Map<number, ChunkLine[]>();

  for (const region of item.regions) {
    // Em pedaços de poucas linhas: o modelo perde o detalhe num recorte grande (D78).
    if (!pageLines.has(region.pageNumber)) pageLines.set(region.pageNumber, await linesFor(region.pageNumber));
    const lines = pageLines.get(region.pageNumber)!;
    const masks = carve(
      figures.flatMap((figure) =>
        figure.regions.filter((mask) => mask.pageNumber === region.pageNumber && overlaps(mask.box, region.box)).map((mask) => mask.box),
      ),
      lines,
    );
    const chunks = chunkBoxes(region.box, lines, { maxHeight: MAX_CHUNK_HEIGHT, minGap: minGapOf(lines) });
    const latex: string[] = [];
    let last: Awaited<ReturnType<MathRecognitionProvider["recognize"]>> | null = null;
    /*
      `null`: o pedaço saiu em branco **e** a camada de texto não tem nada dentro dele. É vazio de verdade (a caixa de
      continuação que o perfil estica por uma margem em branco), e não defeito da renderização: o item não cai por causa
      dele. Pedaço em branco com texto da camada por baixo continua sendo erro (BlankRegionError), como sempre.
    */
    const recognizeChunk = async (chunk: NormalizedBox): Promise<string | null> => {
      let image: Uint8Array;
      try {
        image = await pdf.renderRegion(region.pageNumber, chunk, dpi, masks);
      } catch (error) {
        if (error instanceof BlankRegionError && textInside(chunk, lines, masks).trim() === "") return null;
        throw error;
      }
      last = await recognizer.recognize({ image, mimeType: "image/png", mode: "mixed", layerText: textInside(chunk, lines, masks) });
      return last.latex.trim();
    };
    for (const chunk of chunks) {
      const expected = textInside(chunk, lines, masks);
      // O modelo às vezes resolve o exercício em vez de transcrevê-lo: a resolução sai antes da conferência.
      const read = await recognizeChunk(chunk);
      if (read === null) continue;
      let piece = withoutInventedTail(expected, read);
      /*
        O pedaço que não concorda com a camada de texto é invenção: uma tabela-verdade que o livro
        não tem (p. 18 do vol. 1), uma página inteira sobre outro assunto (p. 46), a pergunta do
        exercício trocada (exercício 51). Uma vez, de novo, em metades — o recorte menor é o que o
        modelo lê melhor. Se ainda não concorda, fica o texto da camada do PDF: perde o símbolo
        que ela não lê, mas não inventa — salvo quando é a camada que lê mal (`keepsModel`).
      */
      // Sem camada de texto no pedaço — a página escaneada —, o modelo é a única leitura.
      // `visionIsSource`: a equação do livro é imagem (Word), que a camada não lê; o que a visão traz a mais é a equação, e não invenção.
      if (!visionIsSource && hasLayer(chunk, lines) && !chunkAgrees(expected, piece)) {
        const halves = chunkBoxes(chunk, lines, { maxHeight: chunk.height / 2, minGap: minGapOf(lines) });
        const retried: string[] = [];
        for (const half of halves.length > 1 ? halves : [chunk]) {
          const own = textInside(half, lines, masks);
          const readHalf = await recognizeChunk(half);
          if (readHalf === null) continue;
          const part = withoutInventedTail(own, readHalf);
          retried.push(!hasLayer(half, lines) || keepsModel(own, part) ? part : layerLatex(own));
        }
        piece = retried.filter((part) => part !== "").join("\n\n");
      }
      latex.push(piece);
    }
    // Todos os pedaços da região em branco: nada a ler, e o item não pode sair como "lido".
    // `last` só muda dentro de `recognizeChunk`: o TS não vê a atribuição e o estreitaria para `never`.
    const read = last as Awaited<ReturnType<MathRecognitionProvider["recognize"]>> | null;
    if (read === null) throw new BlankRegionError(region.pageNumber, region.box);
    const result = { ...read, latex: latex.filter((piece) => piece !== "").join("\n\n") };
    parts.push({
      latex: result.latex,
      confidence: result.confidence,
      alternatives: result.alternatives,
      providerId: result.providerId,
      model: result.model,
      durationMs: result.durationMs,
      recognizedAt: now().toISOString(),
    });
  }

  const confidences = parts.map((part) => part.confidence).filter((c): c is number => c !== null);
  const first = parts[0];

  return {
    latex: parts.map((part) => part.latex.trim()).join("\n\n"),
    confidence: confidences.length > 0 ? Math.min(...confidences) : null,
    alternatives: parts.length === 1 ? (first?.alternatives ?? []) : [],
    providerId: first?.providerId ?? recognizer.id,
    model: first?.model ?? "",
    durationMs: parts.reduce((sum, part) => sum + part.durationMs, 0),
    recognizedAt: now().toISOString(),
  };
}

/**
 * O item inteiro, num recorte só, com o prompt que o perfil pediu (`metadata.visionPrompt`).
 *
 * Sem pedaços e sem a conferência com a camada de texto: o prompt é de item inteiro ("comece pelo
 * número", "mantenha o R."), e um segundo pedaço sem o número faria o modelo inventá-lo; e a
 * camada, num livro digitalizado, é o OCR que estraga justamente a fração — trocar a leitura por
 * ela devolvia o lixo. Quem julga a leitura é a trava da aprovação (capture-guard), que compara com
 * o OCR sem trocá-la.
 */
async function recognizeWhole(
  recognizer: MathRecognitionProvider,
  pdf: OpenedPdf,
  item: Pick<ScanItem, "regions">,
  now: () => Date,
  prompt: string,
  dpi: number,
): Promise<MathResult> {
  const parts: MathResult[] = [];
  let blank: BlankRegionError | null = null;
  for (const region of item.regions) {
    // A continuação que o perfil estica por uma sobra em branco (uma tira de 10 pt no alto da página seguinte)
    // não derruba o item: a região anterior já o leu. Só quando todas saem em branco o item cai.
    let image: Uint8Array;
    try {
      image = await pdf.renderRegion(region.pageNumber, region.box, dpi);
    } catch (error) {
      if (!(error instanceof BlankRegionError)) throw error;
      blank = error;
      continue;
    }
    const result = await recognizer.recognize({ image, mimeType: "image/png", mode: "mixed", prompt });
    parts.push({ ...result, latex: result.latex.trim(), recognizedAt: now().toISOString() });
  }
  if (parts.length === 0 && blank !== null) throw blank;
  const confidences = parts.map((part) => part.confidence).filter((c): c is number => c !== null);
  const first = parts[0];
  return {
    latex: parts.map((part) => part.latex).filter((piece) => piece !== "").join("\n\n"),
    confidence: confidences.length > 0 ? Math.min(...confidences) : null,
    alternatives: parts.length === 1 ? (first?.alternatives ?? []) : [],
    providerId: first?.providerId ?? recognizer.id,
    model: first?.model ?? "",
    durationMs: parts.reduce((sum, part) => sum + part.durationMs, 0),
    recognizedAt: now().toISOString(),
  };
}

/** O prompt que o perfil pediu para o item, se pediu (`metadata.visionPrompt`, ver vision-prompts.ts). */
export function visionPromptOf(item: Pick<ScanItem, "metadata" | "number">): string | undefined {
  return visionPromptFor(item.metadata["visionPrompt"], item.number ?? null);
}

/** O recorte de cada faixa que o perfil entregou à visão (`metadata.visionBoxes`: "página|x|y|largura|altura"). */
export function visionSegments(item: Pick<ScanItem, "metadata">): readonly { readonly pageNumber: number; readonly box: NormalizedBox }[] {
  const boxes = item.metadata["visionBoxes"];
  if (!Array.isArray(boxes)) return [];
  return boxes.flatMap((entry) => {
    const [page, x, y, width, height] = String(entry).split("|").map(Number);
    if ([page, x, y, width, height].some((value) => value === undefined || !Number.isFinite(value))) return [];
    return [{ pageNumber: page!, box: { x: x!, y: y!, width: width!, height: height! } }];
  });
}

/**
 * O reconhecimento **só das faixas** que a geometria não explicou (livro de resoluções).
 *
 * A página decodificada é a base do texto: o que o perfil montou já é LaTeX, e o recorte da visão é
 * o da faixa — uma linha, ou a conta com a fração —, e não o da resolução inteira, em que o modelo
 * trocava uma letra, perdia uma barra e inventava passos. Cada faixa é lida pelo mesmo caminho do
 * item inteiro (`recognizeItem`: pedaços, conferência com a camada, metades) e entra no lugar do
 * marcador dela; a que falha fica vazia, e quem usa o resultado põe o texto decodificado.
 * `latex` é a resolução inteira, com cada faixa no lugar; `segments`, uma entrada por faixa.
 */
export async function recognizeSegments(
  recognizer: MathRecognitionProvider,
  pdf: OpenedPdf,
  item: Pick<ScanItem, "metadata">,
  now: () => Date = () => new Date(),
  figures: readonly Pick<ScanItem, "regions">[] = [],
  linesFor: LinesOf = (pageNumber) => linesOf(pdf, pageNumber),
): Promise<MathResult> {
  const template = typeof item.metadata["latexTemplate"] === "string" ? item.metadata["latexTemplate"] : "";
  const fallbacks = Array.isArray(item.metadata["visionFallbacks"]) ? item.metadata["visionFallbacks"].map(String) : [];
  // O livro digital da Guidorizzi lê cada faixa com o prompt próprio (o recorte já vem apertado na fórmula): sem os
  // pedaços e a conferência com a camada, que numa imagem de fórmula não tem o que conferir.
  const segmentPrompt = visionPromptFor(item.metadata["segmentPrompt"], null);
  const parts: MathResult[] = [];
  const segments: string[] = [];
  let failure: unknown = null;
  for (const segment of visionSegments(item)) {
    try {
      const part = await recognizeItem(
        recognizer,
        pdf,
        { regions: [{ pageNumber: segment.pageNumber, box: segment.box, role: "PRIMARY" }] },
        now,
        figures,
        linesFor,
        segmentPrompt,
      );
      parts.push(part);
      segments.push(part.latex.trim());
    } catch (error) {
      if (!(error instanceof MathRecognitionError || error instanceof BlankRegionError)) throw error;
      failure ??= error;
      segments.push("");
    }
  }
  // Nenhuma faixa lida: o erro é do item, como no reconhecimento de sempre.
  if (parts.length === 0 && failure !== null) throw failure;
  const confidences = parts.map((part) => part.confidence).filter((c): c is number => c !== null);
  const first = parts[0];
  return {
    latex: fillTemplate(
      template,
      segments.map((segment, index) => (segment !== "" ? segment : (fallbacks[index] ?? ""))),
    ),
    confidence: confidences.length > 0 ? Math.min(...confidences) : null,
    alternatives: [],
    providerId: first?.providerId ?? recognizer.id,
    model: first?.model ?? "",
    durationMs: parts.reduce((sum, part) => sum + part.durationMs, 0),
    recognizedAt: now().toISOString(),
    segments,
  };
}

/** A execução foi cancelada enquanto esperava a máquina esfriar: sai do laço, sem falha e sem aviso. */
export class ThermalWaitCancelled extends Error {
  constructor() {
    super("cancelado durante a pausa térmica");
    this.name = "ThermalWaitCancelled";
  }
}

/**
 * O mesmo reconhecedor, que antes de cada chamada espera a máquina esfriar e depois descansa um
 * pouco (ADR 0016). Embrulha a porta, e não o laço: o item tem vários pedaços, e a pausa pode
 * cair entre dois deles sem que nada do que já foi lido se perca.
 */
export function thermallyGated(recognizer: MathRecognitionProvider, thermal: PassThermal): MathRecognitionProvider {
  return {
    id: recognizer.id,
    async recognize(request) {
      if ((await thermal.wait()) === "cancelled") throw new ThermalWaitCancelled();
      try {
        return await recognizer.recognize(request);
      } finally {
        await thermal.rest();
      }
    },
  };
}

/**
 * Como a passada lê: o padrão é o de sempre, um item por vez e uma gravação por item. Na nuvem, a composição
 * (`scan-passes`) entrega o que `AI_CONCURRENCY`, `AI_SAVE_BATCH` e `AI_ITEM_LOG` pedem.
 */
export interface MathPassTuning {
  /** Itens lidos ao mesmo tempo (padrão 1). */
  readonly concurrency?: number;
  /** Itens lidos que viram uma gravação só (padrão 1). */
  readonly saveBatch?: number;
  /** Chamado a cada item lido, com a página dele (o registro que o relatório de custo da nuvem conta). */
  readonly onItemRead?: (pageNumber: number) => void;
}

export function createMathPass(baseRecognizer: MathRecognitionProvider, model: string, tuning: MathPassTuning = {}): MathPass {
  return {
    providerId: baseRecognizer.id,
    model,
    async run({ items, figures, pdf, policy, save, cancelled, progress, tally, thermal }) {
      const recognizer = thermal ? thermallyGated(baseRecognizer, thermal) : baseRecognizer;
      const concurrency = Math.max(1, Math.min(Math.floor(tuning.concurrency ?? 1), 64));
      // O cache de linhas acompanha o pool: cada item em voo pode estar numa página, e continua limitado.
      const linesFor = cachedLinesOf(pdf, LINES_CACHE_PAGES + concurrency - 1);
      const known = figures ?? items;
      const targets = items.filter(
        (item) =>
          // A caixa de exercícios inteira (Geometría): a visão a lê, e os itens saem dessa leitura.
          // O item que o perfil manda ler sozinho (`readApart` ou `readOwnCrop`, ANPEC): o recorte da questão leva só o enunciado.
          (RECOGNIZED_KINDS.has(item.kind) || isTable(item) || isBoxGroup(item) || (item.kind === "ITEM" && (item.metadata["readApart"] === 1 || item.metadata["readOwnCrop"] === 1))) &&
          // O título sem nome é só o rótulo: o parágrafo que emenda nele é reconhecido no texto (D76).
          !(SCAN_KIND_TRAITS[item.kind].heading && item.title === null) &&
          item.reviewState !== "REJECTED" &&
          item.mathResult === null &&
          item.regions.length > 0 &&
          (policy === "always" || item.needsMath),
      );

      const warnings: string[] = [];
      let calls = 0;
      // O que está gravado agora, item a item: a repartição das caixas lê o que esta passada acabou de ler.
      const latest = new Map(items.map((item) => [item.id, item]));

      await progress?.(0, targets.length);

      /*
        Pedidos em paralelo (`tuning.concurrency`, padrão 1 = sequencial, como sempre foi): na IA remota o
        ganho vem de ter vários itens em voo. O banco e o contador entram numa fila só (`serial`): o
        SQLite não aceita duas gravações ao mesmo tempo, e o resto do laço não toca em estado do banco.
      */
      let cursor = 0;
      let stopped = false;
      let queue: Promise<unknown> = Promise.resolve();
      const serial = <T,>(task: () => Promise<T>): Promise<T> => {
        const result = queue.then(task, task);
        queue = result.catch(() => undefined);
        return result;
      };
      // Gravação em lote (`tuning.saveBatch`, padrão 1 = item a item): num disco lento, cada gravação é uma espera; o lote paga uma só.
      const batchSize = Math.max(1, Math.floor(tuning.saveBatch ?? 1));
      const unsaved: ScanItem[] = [];
      const flushSaves = () =>
        serial(async () => {
          const upserts = unsaved.splice(0);
          if (upserts.length > 0) await save({ upserts, deletedIds: [] });
          if (batchSize > 1) await tally?.(calls);
        });
      const worker = async (): Promise<void> => {
        while (!stopped) {
        const index = cursor++;
        const item = targets[index];
        if (item === undefined) return;
        if (await cancelled()) {
          stopped = true;
          return;
        }
        if (index > 0) await serial(async () => progress?.(index, targets.length));
        try {
          // O livro de resoluções entrega à visão só as faixas que a geometria não explicou.
          const segments = visionSegments(item);
          const mathResult =
            segments.length > 0
              ? await recognizeSegments(recognizer, pdf, item, undefined, figuresAround(item, known), linesFor)
              : await recognizeItem(
                  recognizer,
                  pdf,
                  item,
                  undefined,
                  figuresAround(item, known),
                  linesFor,
                  visionPromptOf(item),
                  visionDpiOf(item),
                  item.metadata["visionIsSource"] === 1,
                );
          calls += segments.length > 0 ? segments.length : item.regions.length;
          // A saída do modelo é candidata, não conteúdo (CONTEXT.md, *Reconhecimento*): o item
          // sugerido volta a pedir revisão, a mesma regra do reprocessar à mão (#250, SPG-07).
          // Sem isto, "Aprovar com sugeridos" levava ao acervo LaTeX que ninguém abriu.
          const reviewState = item.reviewState === "AUTO_ACCEPTABLE" ? "NEEDS_REVIEW" : item.reviewState;
          // Ler a caixa de novo desfaz a repartição anterior: a leitura nova é que será repartida.
          const metadata = isBoxGroup(item) ? Object.fromEntries(Object.entries(item.metadata).filter(([key]) => key !== "boxReconciled")) : item.metadata;
          const saved = { ...item, metadata, mathResult, reviewState, diagnostic: diagnosticAfter(item, mathResult.latex) };
          latest.set(item.id, saved);
          unsaved.push(saved);
          if (unsaved.length >= batchSize) await flushSaves();
          tuning.onItemRead?.(item.pageNumber);
        } catch (error) {
          // Cancelado na pausa térmica: o item fica como estava (sem LaTeX, sem aviso) e a passada acaba.
          if (error instanceof ThermalWaitCancelled) {
            stopped = true;
            return;
          }
          if (!(error instanceof MathRecognitionError || error instanceof BlankRegionError)) {
            stopped = true;
            throw error;
          }
          // Recorte em branco: a IA nem foi chamada.
          if (!(error instanceof BlankRegionError)) calls += 1;
          // Um item que o modelo não leu não para o lote: fica sem LaTeX, com o motivo no relatório.
          warnings.push(`${item.originalLabel ?? item.kind} (p. ${item.pageNumber}): ${error.message}`);
        }
        // O contador vai ao banco a cada item: parar no meio da passada não pode zerá-lo.
        if (batchSize === 1) await serial(async () => tally?.(calls));
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
      } finally {
        await flushSaves();
      }

      /*
        As caixas lidas inteiras viram questões: a leitura é repartida pelos números, a trava corta o que passou
        do recorte, e a questão que o OCR não segmentou é criada. Só na varredura (as figuras vêm dos itens): o
        item reprocessado sozinho não traz os irmãos, e repartiria a caixa sem eles. Cancelado, fica para a
        retomada — a leitura da caixa já está gravada, e a repartição não a refaz.
      */
      if (figures === undefined && !(await cancelled())) {
        const changes = reconcileBoxReadings([...latest.values()], () => randomUUID());
        if (changes.upserts.length > 0) await save({ upserts: changes.upserts, deletedIds: [...changes.deletedIds] });
      }

      await progress?.(targets.length, targets.length);
      return { calls, warnings };
    },
  };
}
