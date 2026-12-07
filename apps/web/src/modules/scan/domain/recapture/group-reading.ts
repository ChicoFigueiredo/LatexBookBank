import type { NormalizedBox, Rect } from "@/shared/geometry/normalized-box";

/**
 * O que a visão leu de um grupo de exercícios, no formato em que fica no cache da recaptura.
 *
 * A chave de cada leitura é o grupo, a página e o recorte (`tileKey`): quem aplica no banco real acha a leitura
 * por ela, sem chamar a IA. O cache guarda também o **plano** dos pedaços (o recorte de cada um), porque refazê-lo
 * exigiria renderizar o PDF de novo.
 */
export const RECAPTURE_CACHE_VERSION = 1;

/** A versão do motor que marca a execução da recaptura (`ScanRun.engineVersion`): quem a criou é reconhecível depois. */
export const RECAPTURE_ENGINE = "recaptura-aritmetica@1";

export interface TileRead {
  readonly pageNumber: number;
  readonly role: "header" | "body";
  /** O pedaço, em frações da página. */
  readonly box: NormalizedBox;
  readonly dpi: number;
  /** O que a visão escreveu, como veio (já sem cerca de código). */
  readonly text: string;
  readonly durationMs: number;
  readonly recognizedAt: string;
  /** Pixels vermelhos do recorte (ver `redPixelsOf`): ausente quando ainda não foi medido. */
  readonly redPixels?: number;
}

export interface BoxRead {
  readonly pageNumber: number;
  /** A caixa amarela, em pontos da página. */
  readonly rect: Rect;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly tab: boolean;
  readonly origin: "anchor" | "continuation";
  /** O plano da caixa: todos os pedaços, lidos ou não. */
  readonly tiles: readonly TilePlanned[];
}

export interface TilePlanned {
  readonly role: "header" | "body";
  readonly box: NormalizedBox;
  readonly dpi: number;
}

export interface GroupReading {
  readonly version: typeof RECAPTURE_CACHE_VERSION;
  readonly promptVersion: number;
  readonly model: string;
  readonly publicationId: string;
  /** O número do exercício ("145"). */
  readonly label: string;
  readonly groupNodeId: string;
  readonly boxes: readonly BoxRead[];
  readonly reads: readonly TileRead[];
}

const round = (value: number): string => value.toFixed(4);

/** A chave de um pedaço: página e recorte. */
export const tileKey = (pageNumber: number, box: NormalizedBox): string => `${pageNumber}:${round(box.x)}:${round(box.y)}:${round(box.width)}:${round(box.height)}`;

/** O cache está completo: todo pedaço do plano tem a sua leitura. */
export function isComplete(reading: GroupReading): boolean {
  const done = new Set(reading.reads.map((read) => tileKey(read.pageNumber, read.box)));
  return reading.boxes.every((box) => box.tiles.every((tile) => done.has(tileKey(box.pageNumber, tile.box))));
}

export function readOf(reading: GroupReading, pageNumber: number, box: NormalizedBox): TileRead | null {
  const key = tileKey(pageNumber, box);
  return reading.reads.find((read) => tileKey(read.pageNumber, read.box) === key) ?? null;
}
