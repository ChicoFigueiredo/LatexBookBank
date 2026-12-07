import { latexToPlain, modelLatex, withLatexSymbols } from "./approval-latex";
import { readingProblem, trimAnswer, trimInvention, withoutAnswer, type ReadingContext } from "./geometria-capture-guard";
import type { ProposedRegion } from "./proposal";
import { snapshotOf, type MathResult, type ScanItem } from "./scan-item";

/**
 * A leitura da **caixa de exercícios inteira** (`book-baldor-geometria-v1`, versão 2).
 *
 * O OCR da *Geometría* lê o número do item (cinza, miúdo, sob a marca d'água) em ~40% das vezes: separar os itens
 * por ele juntava vários num só (a questão 2 com os itens 3 a 5) e perdia os outros. Na versão 2 a visão lê a caixa
 * toda (ou um bloco dela, se for grande), e os itens saem **da leitura dela**, separados pelos números "1.", "2.":
 *
 * 1. `parseBoxReading` parte a leitura nos números, confere a sequência (o item é o seguinte ao anterior; um salto
 *    é dito, e não escondido) e desgruda o item que a visão juntou na mesma linha ("… R. 4 3. Hallar…");
 * 2. `reconcileBoxReadings` dá a cada questão a sua fatia (a leitura passa pela trava: o que passou do recorte é
 *    cortado, o que não compila cai para o OCR), cria a questão que o OCR não segmentou, e avisa — no grupo e na
 *    questão anterior — os números que a leitura não tem.
 *
 * Nada é apagado: a questão que o OCR segmentou e a visão não leu fica, com o texto do OCR e o aviso.
 */

export interface BoxPiece {
  readonly number: number;
  /** O item como a visão o escreveu, com o número na frente. */
  readonly text: string;
  /**
   * A lista a que o item pertence: a caixa pode ter duas ("37–40" da página anterior e a lista nova "1–10"), e a
   * segunda recomeça no 1. 0 é a primeira.
   */
  readonly list: number;
  /** A instrução da lista do item ("Simplificar transformando en producto:"), ou "" quando a lista não tem a sua. */
  readonly instruction: string;
}

export interface BoxParse {
  /**
   * A instrução do bloco ("Hallar el valor de:"): o texto antes do primeiro item; sem ele, a primeira que uma
   * lista seguinte trouxe. Cada item guarda a da lista dele em `BoxPiece.instruction`.
   */
  readonly instruction: string;
  readonly pieces: readonly BoxPiece[];
  /** Os números que a sequência mostra e a leitura não tem (entre o primeiro e o último lidos). */
  readonly missing: readonly number[];
  /** A caixa é uma tabela de respostas ("[TABLA]"): não há itens a ler. */
  readonly table: boolean;
}

const LEAD = /^\s*(?:\*\*|\\textbf\{)?\s*\$?\s*(\d{1,3})\s*[.)]\s*(?=\S)/;
/** Um número no meio da linha, depois de espaço, e o que vem depois dele começa como um enunciado. */
const INLINE = /(?<=\s)(\d{1,3})\s?\.\s+(?=[A-ZÁÉÍÓÚÑ¿¡$\\])/g;
const TABLE = /\[\s*TABLA\s*\]/i;

const maskMath = (text: string): string => text.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, (math) => "§".repeat(math.length));

/** O número seguinte da sequência (ou o que pula um só): o que abre um item. O primeiro vale até `firstMax`. */
const follows = (last: number | null, n: number, firstMax: number): boolean => (last === null ? n <= firstMax : n === last + 1 || n === last + 2);

export function parseBoxReading(reading: string, options: { readonly firstMax?: number } = {}): BoxParse {
  const table = TABLE.test(reading);
  const text = reading.replace(TABLE, "").trim();
  const firstMax = Math.max(3, options.firstMax ?? 3);
  const instruction: string[] = [];
  const pieces: { number: number; list: number; lines: string[] }[] = [];
  /** A instrução de cada lista que recomeça (a da primeira é `instruction`). */
  const laterInstructions: string[] = [];
  let pendingInstruction = "";
  let list = 0;
  const missing: number[] = [];
  const append = (chunk: string): void => {
    if (chunk === "") return;
    const last = pieces.at(-1);
    if (last) last.lines.push(chunk);
    else instruction.push(chunk);
  };

  const rows = text.split("\n").filter((line) => line.trim() !== "");
  /** O número que abre a linha, ou null. */
  const leadOf = (line: string): number | null => {
    const lead = LEAD.exec(line);
    return lead ? Number.parseInt(lead[1]!, 10) : null;
  };
  for (const [rowIndex, line] of rows.entries()) {
    const masked = maskMath(line);
    const candidates: { at: number; n: number }[] = [];
    const lead = LEAD.exec(line);
    if (lead) candidates.push({ at: 0, n: Number.parseInt(lead[1]!, 10) });
    for (const match of masked.matchAll(INLINE)) {
      if (lead && match.index! < lead[0].length) continue;
      candidates.push({ at: match.index!, n: Number.parseInt(match[1]!, 10) });
    }
    // Só abre item o número que é o seguinte da sequência: "2. 5 cm" no meio do enunciado é texto.
    let last = pieces.at(-1)?.number ?? null;
    const accepted: { at: number; n: number; restart: boolean }[] = [];
    for (const candidate of candidates) {
      // O primeiro item de um bloco que continua o anterior abre num número alto ("37."): vale se o seguinte vem logo depois.
      const startsRun = last === null && candidate.at === 0 && candidate.n > firstMax && rows.slice(rowIndex + 1, rowIndex + 4).some((next) => leadOf(next) === candidate.n + 1);
      // A caixa com duas listas (os itens 37 a 40 que vêm da página anterior, e a lista nova "1." a "10.") recomeça no 1.
      const restarts = last !== null && last >= 2 && candidate.n === 1 && candidate.at === 0;
      if (!(follows(last, candidate.n, firstMax) || startsRun || restarts) || (last === null && candidate.at !== 0)) continue;
      accepted.push({ ...candidate, restart: restarts && !follows(last, candidate.n, firstMax) });
      last = candidate.n;
    }
    if (accepted.length === 0) {
      // "Simplificar transformando en producto:" logo antes do recomeço em 1: é a instrução da lista nova, e não do item anterior.
      if (pieces.length > 0 && /:\s*$/.test(line.trim()) && line.trim().length <= 140 && leadOf(rows[rowIndex + 1] ?? "") === 1) {
        pendingInstruction = line.trim();
        continue;
      }
      append(line.trim());
      continue;
    }
    append(line.slice(0, accepted[0]!.at).trim());
    for (const [index, cut] of accepted.entries()) {
      const before = pieces.at(-1)?.number;
      if (before !== undefined && cut.n === before + 2) missing.push(before + 1);
      if (cut.restart) {
        list++;
        laterInstructions[list - 1] = pendingInstruction;
        pendingInstruction = "";
      }
      pieces.push({ number: cut.n, list, lines: [line.slice(cut.at, accepted[index + 1]?.at ?? line.length).trim()] });
    }
  }
  const first = instruction.join(" ").trim();
  return {
    instruction: first !== "" ? first : (laterInstructions.find((later) => later !== "") ?? ""),
    pieces: pieces.map((piece) => ({
      number: piece.number,
      text: piece.lines.join("\n").trim(),
      list: piece.list,
      instruction: piece.list === 0 ? first : (laterInstructions[piece.list - 1] ?? ""),
    })),
    missing,
    table,
  };
}

// ---------------------------------------------------------------------------------------------
// Da leitura da caixa às questões
// ---------------------------------------------------------------------------------------------

export interface BoxChanges {
  readonly upserts: readonly ScanItem[];
  readonly deletedIds: readonly string[];
}

/** O item da caixa é lido pela visão da caixa inteira (`metadata.boxRead`), e a leitura ainda não foi repartida. */
export const isUnreconciledBox = (item: ScanItem): boolean =>
  item.kind === "EXERCISE_GROUP" &&
  item.metadata["boxRead"] !== undefined &&
  item.metadata["boxReconciled"] === undefined &&
  item.mathResult !== null &&
  item.reviewedLatex === null &&
  item.reviewState !== "REJECTED";

/** A caixa lida pela visão: o grupo alvo da passada de reconhecimento (`geometria-caja`, `geometria-ficha`). */
export const isBoxGroup = (item: Pick<ScanItem, "kind" | "metadata">): boolean => item.kind === "EXERCISE_GROUP" && item.metadata["boxRead"] !== undefined;

/** O "item" é só número: "3. 345 R. 345" — uma célula de tabela de respostas, e não um exercício. */
const numericOnly = (text: string): boolean => text.replace(/^\s*\d{1,3}\s*[.)]/, "").replace(/\bR\s?\./g, " ").replace(/[$\s]/g, "").replace(/[\d.,]/g, "") === "";

/** O item tem enunciado em texto (e não só números e símbolos de um desenho). */
const hasStatement = (text: string): boolean => /\p{L}{4,}/u.test(text.replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$/g, " ").replace(/^\s*\d{1,3}\s*[.)]/, ""));

const numbers = (list: readonly number[]): string => list.join(", ");

type Metadata = Record<string, string | number | readonly string[]>;

const withReview = (metadata: ScanItem["metadata"], note: string): Metadata => {
  const known = metadata["captureReview"];
  return { ...metadata, captureReview: typeof known === "string" && known !== "" && !known.includes(note) ? `${known}; ${note}` : note };
};

/** A chave que ninguém usa ainda (a da execução inteira): repetida, ganha um sufixo, e fica registrada. */
function uniqueKey(wanted: string, taken: Set<string>): string {
  let key = wanted;
  for (let attempt = 2; taken.has(key); attempt++) key = `${wanted}~${attempt}`;
  taken.add(key);
  return key;
}

/** O "R." sem resposta no fim ("R.:"): a página não o tem, a visão o escreveu. */
const EMPTY_ANSWER = /(?:^|\s)R\s?\.\s*:?\s*$/;
const ONE_ANSWER = /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/g;

/**
 * Reparte a leitura de cada caixa entre as questões dela.
 *
 * Para cada grupo lido pela caixa e ainda não repartido: a leitura é partida nos números; cada fatia passa pela trava
 * (corta o que passou do recorte, cai para o OCR o que não compila); a questão que o OCR segmentou recebe a fatia
 * dela; a que o OCR não segmentou é **criada**, com a caixa inteira como recorte; os números que faltam são ditos no
 * grupo e na questão anterior. O resultado só tem o que mudou — as ordens de classificação dos itens depois de
 * uma questão criada andam junto.
 */
export function reconcileBoxReadings(items: readonly ScanItem[], newId: () => string): BoxChanges {
  const groups = items.filter(isUnreconciledBox);
  if (groups.length === 0) return { upserts: [], deletedIds: [] };

  const next = new Map<string, ScanItem>();
  // A chave é única na execução (runId, key): as que já existem e as que esta repartição cria não se repetem.
  const keys = new Set(items.map((item) => item.key));
  let insertions: { readonly item: ScanItem; readonly after: string }[] = [];
  const get = (item: ScanItem): ScanItem => next.get(item.id) ?? item;

  for (const group of groups) {
    const result = group.mathResult!;
    const children = items.filter((item) => item.parentKey === group.key && item.kind === "QUESTION" && item.reviewState !== "REJECTED");
    const byNumber = new Map(children.filter((child) => child.number !== null).map((child) => [Number.parseInt(child.number!, 10), child]));
    const answerless = group.metadata["answerless"] === 1;
    const ready = withLatexSymbols(modelLatex(result.latex));
    // A caixa que continua a da página anterior abre num número alto ("5. Demostrar…"): sem nenhum item no começo,
    // vale o primeiro número que abre uma linha, e a sequência dali em diante é conferida do mesmo jeito.
    const first = parseBoxReading(ready);
    const parsed = first.table || first.pieces.length > 0 ? first : parseBoxReading(ready, { firstMax: 999 });

    // A ficha de figuras (nenhum enunciado em texto): o que a visão leu são valores soltos do desenho ("4. $2.5$"), não itens.
    const pieces = answerless ? parsed.pieces.filter((piece) => hasStatement(piece.text)) : parsed.pieces;
    const onlyFigures = answerless && parsed.pieces.length > 0 && pieces.length === 0;
    // A tabela de respostas que a visão leu como itens ("3. 345 R. 345"): células de número, e nenhum enunciado.
    const isTable = parsed.table || (pieces.length >= 3 && pieces.filter((piece) => numericOnly(piece.text)).length >= pieces.length * 0.6);

    if (isTable || pieces.length === 0) {
      const why = isTable
        ? "a caixa é uma tabela de respostas, fora do escopo: nenhum item foi lido"
        : onlyFigures
          ? "a ficha só tem figuras (a visão leu apenas valores soltos do desenho): fora do escopo, nenhum item foi criado"
          : "a visão não leu nenhum item numerado na caixa: os itens ficam com o texto do OCR";
      next.set(group.id, { ...group, metadata: { ...withReview(group.metadata, why), boxReconciled: 1 } });
      for (const child of children) {
        // A leitura da caixa não deu itens: o item volta à fila da visão item a item.
        next.set(child.id, { ...child, needsMath: isTable || onlyFigures ? child.needsMath : true, metadata: withReview(child.metadata, why) });
      }
      continue;
    }

    const read = new Set(pieces.map((piece) => piece.number));
    const last = pieces.at(-1)!.number;
    const missing = [...new Set([...parsed.missing, ...[...byNumber.keys()].filter((n) => n > last && !read.has(n))])].sort((a, b) => a - b);

    const perItemMs = Math.round(result.durationMs / pieces.length);
    // A instrução do bloco vale a que a visão leu; sem ela, fica a do OCR (que pode ser lixo), dita na revisão.
    const instruction = parsed.instruction;
    const groupNote =
      instruction === "" && typeof group.metadata["instruction"] === "string" ? "a instrução do bloco veio do OCR (a visão não a leu): confira no recorte" : null;
    let previous: ScanItem | null = null;
    // Quantas vezes o número já abriu um item nesta caixa: a lista que recomeça no 1 repete os números da primeira.
    const occurrences = new Map<number, number>();
    for (const piece of pieces) {
      const occurrence = (occurrences.get(piece.number) ?? 0) + 1;
      occurrences.set(piece.number, occurrence);
      // A questão que o OCR segmentou é do primeiro item com aquele número; o da lista seguinte nasce da leitura.
      const child = occurrence === 1 ? byNumber.get(piece.number) : undefined;
      // A instrução vale a da lista do item. A primeira lista, sem ela, fica com a do OCR (dita na revisão); a lista
      // que recomeça e não traz a sua não herda a da primeira: seria a instrução de outro exercício.
      const instruction = piece.instruction;
      const firstList = piece.list === 0;
      const instructionNote =
        firstList && instruction === "" && typeof group.metadata["instruction"] === "string"
          ? "a instrução do bloco veio do OCR (a visão não a leu): confira no recorte"
          : null;
      const restartNote = firstList || instruction !== "" ? null : "lista que recomeça no 1 sem instrução própria na leitura: confira no recorte";
      const ctx: ReadingContext = { kind: "question", ocr: child?.text ?? "", part: null, lines: null, answerless, number: String(piece.number) };
      const cut = trimInvention(piece.text, ctx);
      const answer = trimAnswer(cut.text, ctx);
      const emptied = EMPTY_ANSWER.test(answer.text) ? withoutAnswer(answer.text) : null;
      const text = emptied ?? answer.text;
      const notes = [...cut.problems, ...answer.problems, ...(emptied === null ? [] : ['a visão escreveu um "R." sem resposta: tirei']), ...(instructionNote === null ? [] : [instructionNote]), ...(restartNote === null ? [] : [restartNote])];
      const problem = readingProblem(text, ctx);
      const usable = problem === null || problem.soft;
      if (problem !== null) notes.push(problem.message + (problem.soft ? "" : child ? "; ficou o texto do OCR" : "; a leitura entra como texto, confira"));
      const mathResult: MathResult | null = usable
        ? { latex: text, confidence: result.confidence, alternatives: [], providerId: result.providerId, model: result.model, durationMs: perItemMs, recognizedAt: result.recognizedAt }
        : null;
      const answered = (text.match(ONE_ANSWER) ?? []).length === 1;
      const evidence = ["item lido da caixa inteira pela visão, separado pelo número", ...notes.map((note) => `visão: ${note}`)];

      if (child) {
        const base = get(child);
        const metadata: Metadata = { ...base.metadata, boxRead: 1 };
        // Os avisos do OCR (número pela sequência, caixa inteira como um item) valem para a leitura que a visão trocou.
        delete metadata["captureNeedsVision"];
        delete metadata["notSegmented"];
        if (usable) delete metadata["captureReview"];
        if (answered) metadata["answerMark"] = "R.";
        if (instruction !== "") metadata["instruction"] = instruction;
        const updated: ScanItem = {
          ...base,
          mathResult: base.reviewedLatex === null && base.reviewedText === null ? mathResult : base.mathResult,
          reviewState: base.reviewState === "AUTO_ACCEPTABLE" ? "NEEDS_REVIEW" : base.reviewState,
          evidence: [...base.evidence, ...evidence],
          metadata: notes.length === 0 ? metadata : withReview(metadata, notes.join("; ")),
        };
        next.set(child.id, updated);
        previous = updated;
      } else {
        const regions: ProposedRegion[] = group.regions.map((region, index) => ({ ...region, role: index === 0 ? "PRIMARY" : "CONTINUATION" }));
        const metadata: Metadata = {
          boxRead: 1,
          visionPrompt: "geometria-item",
          visionDpi: 600,
          captureGuard: 1,
          geoGuard: 1,
          ...(answerless ? { answerless: 1 } : {}),
          ...(answered ? { answerMark: "R." } : {}),
          ...(instruction !== "" ? { instruction } : firstList && typeof group.metadata["instruction"] === "string" ? { instruction: group.metadata["instruction"] } : {}),
          captureReview: ["o OCR não segmentou este item: ele saiu da leitura da caixa, e o recorte é a caixa inteira", ...notes].join("; "),
        };
        const proposed = {
          key: uniqueKey(`QUESTION:${group.pageNumber}:${group.key}:${piece.number}:caja${occurrence > 1 ? occurrence : ""}`, keys),
          parentKey: group.key,
          kind: "QUESTION" as const,
          originalLabel: `${piece.number}.`,
          number: String(piece.number),
          title: null,
          pageNumber: group.pageNumber,
          printedPage: null,
          regions,
          // Sem leitura utilizável, a fatia entra como o texto do item (escapado na aprovação): é o que há. Sem o
          // LaTeX dela: o `$` que sobrasse virava `\$`, e a separação do "R." (que procura a matemática) o lia errado.
          text: usable ? "" : piece.text.split("\n").map(latexToPlain).filter((line) => line !== "").join("\n"),
          latex: null,
          needsMath: false,
          confidence: 0.6,
          confidenceParts: { pattern: 0.7, layout: 0.5, continuity: 0.8 },
          evidence: ["item criado a partir da leitura da caixa inteira (o OCR não o segmentou)", ...evidence],
          diagnostic: null,
          metadata,
          reviewState: "NEEDS_REVIEW" as const,
        };
        const created: ScanItem = {
          ...proposed,
          id: newId(),
          sortOrder: 0,
          reviewedText: null,
          reviewedLatex: null,
          proposed: snapshotOf(proposed),
          origin: "SCAN",
          aiDecision: null,
          mathResult,
          documentNodeId: null,
          approvedAt: null,
        };
        insertions = [...insertions, { item: created, after: previous?.key ?? group.key }];
        previous = created;
      }
    }

    // Os itens que o OCR segmentou e a visão não leu: ficam, com o texto do OCR e o aviso.
    for (const child of children) {
      const n = child.number === null ? Number.NaN : Number.parseInt(child.number, 10);
      if (Number.isNaN(n) || read.has(n)) continue;
      const base = get(child);
      next.set(child.id, { ...base, needsMath: true, metadata: withReview(base.metadata, `a visão não leu o item ${n} na caixa: ficou o texto do OCR`) });
    }
    // Cada número que falta é dito na questão que vem antes dele.
    for (const n of missing) {
      const before = [...read].filter((m) => m < n).sort((a, b) => b - a)[0];
      if (before === undefined) continue;
      const note = `falta o item ${n} logo depois deste: a visão não o leu`;
      const existing = byNumber.get(before);
      if (existing) {
        const base = get(existing);
        next.set(existing.id, { ...base, metadata: withReview(base.metadata, note) });
      } else {
        // A questão criada desta caixa com aquele número (a última, se a lista recomeçou): a de outra caixa não é a dela.
        const at = insertions.map((entry) => entry.item.parentKey === group.key && entry.item.number === String(before)).lastIndexOf(true);
        insertions = insertions.map((entry, index) => (index === at ? { ...entry, item: { ...entry.item, metadata: withReview(entry.item.metadata, note) } } : entry));
      }
    }

    // O que o OCR disse que faltava (a sequência dos números que ele leu) vale menos que a leitura da caixa.
    const metadata: Metadata = { ...group.metadata, boxReconciled: 1, boxItems: pieces.length };
    delete metadata["captureReview"];
    delete metadata["missingItems"];
    if (instruction !== "") metadata["instruction"] = instruction;
    const groupNotes: string[] = groupNote === null ? [] : [groupNote];
    if (missing.length > 0) {
      metadata["missingItems"] = missing.join(",");
      groupNotes.push(`a leitura da caixa não tem os itens ${numbers(missing)}: confira no recorte`);
    }
    const reviewed: Metadata = groupNotes.length > 0 ? { ...withReview(metadata, groupNotes.join("; ")) } : metadata;
    next.set(group.id, { ...get(group), metadata: reviewed, evidence: [...group.evidence, `a visão leu a caixa inteira e a repartiu em ${pieces.length} itens`, ...groupNotes] });
  }

  return placed(items, next, insertions);
}

/** As ordens de classificação depois das questões criadas: cada uma entra depois da anterior e dos itens dela. */
function placed(items: readonly ScanItem[], next: ReadonlyMap<string, ScanItem>, insertions: readonly { readonly item: ScanItem; readonly after: string }[]): BoxChanges {
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder).map((item) => next.get(item.id) ?? item);
  for (const { item, after } of insertions) {
    const at = ordered.findIndex((candidate) => candidate.key === after);
    let end = at + 1;
    // Os descendentes do item anterior (a figura da questão) vêm antes da questão nova.
    const family = new Set([after]);
    while (end < ordered.length && ordered[end]!.parentKey !== null && family.has(ordered[end]!.parentKey!)) {
      family.add(ordered[end]!.key);
      end++;
    }
    ordered.splice(at < 0 ? ordered.length : end, 0, item);
  }
  const original = new Map(items.map((item) => [item.id, item]));
  const upserts: ScanItem[] = [];
  for (const [index, item] of ordered.entries()) {
    const before = original.get(item.id);
    const moved = item.sortOrder !== index;
    if (before === item && !moved) continue;
    upserts.push(moved ? { ...item, sortOrder: index } : item);
  }
  return { upserts, deletedIds: [] };
}
