import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import { ARITMETICA_CAJA_PROMPT_VERSION, aritmeticaCajaPrompt } from "../domain/profiles/aritmetica-caja-prompt";
import type { GroupBox } from "../domain/recapture/box-chain";
import { joinSilentTiles, planTiles, tileDpi, type InkGrid } from "../domain/recapture/box-tiling";
import {
  RECAPTURE_CACHE_VERSION,
  readOf,
  tileKey,
  type BoxRead,
  type GroupReading,
  type TileRead,
} from "../domain/recapture/group-reading";
import { BlankRegionError, type OpenedPdf } from "./pdf-document";

/**
 * A leitura, pela visão, das caixas de um grupo de exercícios (recaptura aditiva da *Aritmética*).
 *
 * Cada caixa é partida em pedaços (`planTiles`); cada pedaço vai **uma vez** à visão, e a resposta fica no cache
 * do grupo (`RecaptureCache`), gravado a cada pedaço. Ler de novo o mesmo grupo não chama a IA: o que está no cache
 * vale. Com `allowCalls: false` — o modo de quem aplica no banco real — um pedaço sem leitura é erro, e não chamada.
 */

export interface RecaptureCache {
  load(label: string): Promise<GroupReading | null>;
  save(reading: GroupReading): Promise<void>;
}

/** O que `readGroup` pede da imagem, que o domínio não conhece: decodificar o PNG e quadrar a imagem. */
export interface TileImages {
  /** A grade de tinta de um PNG. */
  inkOf(png: Uint8Array): Promise<InkGrid>;
  /** O PNG numa imagem quadrada, com o fundo do próprio recorte: o modelo achata a imagem num quadrado. */
  square(png: Uint8Array): Promise<Uint8Array>;
  /** Os pixels vermelhos de um PNG (a resposta impressa é vermelha). Opcional: o leitor de teste não mede. */
  redPixels?(png: Uint8Array): Promise<number>;
}

export interface GroupToRead {
  readonly publicationId: string;
  readonly label: string;
  readonly groupNodeId: string;
  readonly boxes: readonly GroupBox[];
}

export interface RecaptureReadDeps {
  readonly pdf: OpenedPdf;
  readonly recognizer: MathRecognitionProvider;
  readonly cache: RecaptureCache;
  readonly images: TileImages;
  readonly model: string;
  readonly now?: () => Date;
  /** Falso: um pedaço que o cache não tem é erro, e a IA não é chamada nem o PDF renderizado. */
  readonly allowCalls?: boolean;
  /** Só planeja as caixas (renderiza para achar os pedaços) e grava o plano: nenhum pedaço é lido. */
  readonly planOnly?: boolean;
}

export interface GroupReadOutcome {
  readonly reading: GroupReading;
  readonly calls: number;
  readonly failures: readonly string[];
}

/** A resolução em que a caixa é renderizada só para achar linhas e colunas. */
const ANALYSIS_DPI = 40;
const same = (a: BoxRead, b: GroupBox): boolean => a.pageNumber === b.pageNumber && Math.abs(a.rect.y0 - b.rect.y0) < 2 && Math.abs(a.rect.x0 - b.rect.x0) < 2;

/** O plano de pedaços de uma caixa: o do cache, quando a caixa já foi planejada, ou o que a tinta dela mostra. */
async function planBox(deps: RecaptureReadDeps, box: GroupBox, known: GroupReading | null): Promise<BoxRead> {
  const cached = known?.boxes.find((candidate) => same(candidate, box));
  if (cached) return cached;
  if (deps.allowCalls === false) throw new Error(`o cache não tem a caixa da p. ${box.pageNumber}`);
  const page = { width: box.width, height: box.height };
  const full = toNormalizedBox(box.rect, page);
  const grid = await deps.images.inkOf(await deps.pdf.renderRegion(box.pageNumber, full, ANALYSIS_DPI));
  const widthPt = box.rect.x1 - box.rect.x0;
  const heightPt = box.rect.y1 - box.rect.y0;
  const tiles = planTiles(grid, { widthPt, heightPt, tab: box.tab }).map((tile) => {
    const rect = {
      x0: box.rect.x0 + tile.x0 * widthPt,
      x1: box.rect.x0 + tile.x1 * widthPt,
      y0: box.rect.y0 + tile.y0 * heightPt,
      y1: box.rect.y0 + tile.y1 * heightPt,
    };
    return { role: tile.role, box: toNormalizedBox(rect, page), dpi: tileDpi(rect.x1 - rect.x0, rect.y1 - rect.y0) };
  });
  return { pageNumber: box.pageNumber, rect: box.rect, pageWidth: box.width, pageHeight: box.height, tab: box.tab, origin: box.origin, tiles };
}

export async function readGroup(deps: RecaptureReadDeps, group: GroupToRead): Promise<GroupReadOutcome> {
  const now = deps.now ?? (() => new Date());
  const known = await deps.cache.load(group.label);
  if (known && (known.promptVersion !== ARITMETICA_CAJA_PROMPT_VERSION || known.version !== RECAPTURE_CACHE_VERSION)) {
    throw new Error(`o cache do exercício ${group.label} é de outra versão do prompt: apague-o para ler de novo`);
  }
  const boxes: BoxRead[] = [];
  for (const box of group.boxes) boxes.push(await planBox(deps, box, known));
  let reading: GroupReading = {
    version: RECAPTURE_CACHE_VERSION,
    promptVersion: ARITMETICA_CAJA_PROMPT_VERSION,
    model: deps.model,
    publicationId: group.publicationId,
    label: group.label,
    groupNodeId: group.groupNodeId,
    boxes,
    reads: known?.reads ?? [],
  };
  if (!known || known.boxes.length !== boxes.length) await deps.cache.save(reading);

  const failures: string[] = [];
  let calls = 0;
  if (deps.planOnly) return { reading, calls, failures };
  const prompt = aritmeticaCajaPrompt();

  const readMissing = async (index: number): Promise<void> => {
    const box = reading.boxes[index]!;
    for (const tile of box.tiles) {
      if (readOf(reading, box.pageNumber, tile.box)) continue;
      if (deps.allowCalls === false) {
        failures.push(`p. ${box.pageNumber} ${tileKey(box.pageNumber, tile.box)}: sem leitura no cache`);
        continue;
      }
      const keep = async (text: string, durationMs: number, redPixels?: number): Promise<void> => {
        const read: TileRead = { pageNumber: box.pageNumber, role: tile.role, box: tile.box, dpi: tile.dpi, text, durationMs, recognizedAt: now().toISOString(), ...(redPixels === undefined ? {} : { redPixels }) };
        reading = { ...reading, reads: [...reading.reads, read] };
        await deps.cache.save(reading);
      };
      try {
        const png = await deps.pdf.renderRegion(box.pageNumber, tile.box, tile.dpi);
        const image = await deps.images.square(png);
        calls++;
        const result = await deps.recognizer.recognize({ image, mimeType: "image/png", mode: "mixed", prompt });
        await keep(result.latex.trim(), result.durationMs, deps.images.redPixels ? await deps.images.redPixels(png) : undefined);
      } catch (error) {
        if (error instanceof BlankRegionError) {
          await keep("", 0);
          continue;
        }
        if (!(error instanceof MathRecognitionError)) throw error;
        failures.push(`p. ${box.pageNumber} ${tileKey(box.pageNumber, tile.box)}: ${error.message}`);
      }
    }
  };

  for (let index = 0; index < reading.boxes.length; index++) {
    await readMissing(index);
    // A coluna só de respostas ("R. 72"), cortada de seu item pelo vão largo: lê-se de novo junto da vizinha.
    const box = reading.boxes[index]!;
    const joined = joinSilentTiles(box.tiles, (tile) => readOf(reading, box.pageNumber, tile.box)?.text ?? null, { width: box.pageWidth, height: box.pageHeight });
    if (joined.changed && deps.allowCalls !== false) {
      reading = { ...reading, boxes: reading.boxes.map((candidate, at) => (at === index ? { ...candidate, tiles: joined.tiles } : candidate)) };
      await deps.cache.save(reading);
      await readMissing(index);
    }
  }
  return { reading, calls, failures };
}
