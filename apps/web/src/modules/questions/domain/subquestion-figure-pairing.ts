import { findMarkers, letterOf, letterRun, prepare, segmentsOf, withoutTrailingFigures } from "./subquestion-markers";

/**
 * O emparelhamento das figuras com as letras (ADR 0012): quando o livro põe as partes só nas
 * figuras ("determine x nos casos: a) b)" e duas figuras), a figura da letra é o texto da
 * subquestão da letra. O scan deixa as figuras soltas no fim do texto, na ordem em que as achou, e
 * as letras no enunciado, na ordem do texto — com duas colunas, a ordem das duas não é a mesma, e
 * o divisor desiste.
 *
 * Aqui mora só a regra, sem rede e sem banco: ler a disposição do texto, conferir a resposta de
 * quem olhou o PDF (a IA só **emparelha**: nunca escreve texto) e reescrever o texto com cada
 * figura junto da sua letra — que é a forma que o divisor já sabe dividir.
 */

/** Abaixo disto a resposta da IA não muda nada (o mesmo piso do árbitro de estrutura). */
export const MIN_PAIRING_CONFIDENCE = 0.8;

export interface FigureLayout {
  /** As letras da lista, na ordem em que aparecem no texto: `["a", "c", "b", "d"]`. */
  readonly letters: readonly string[];
  /** As figuras soltas no fim do texto, na ordem, cada uma como o bloco `\begin{figure}…`. */
  readonly figures: readonly string[];
}

export interface FigurePair {
  readonly letter: string;
  /** A posição da figura entre as do fim do texto, a partir de 1. */
  readonly figure: number;
}

export interface FigurePairing {
  /** Na ordem da letra. */
  readonly pairs: readonly FigurePair[];
  readonly confidence: number;
}

/**
 * A lista de letras do texto e as figuras soltas no fim dele — ou `null` quando não há as duas
 * coisas ou a lista não é limpa (letra repetida ou faltando: aí o texto não tem como dizer qual é
 * qual, e nem a figura ajudaria).
 */
export function figureLayout(text: string): FigureLayout | null {
  if (text.trim() === "") return null;
  const prepared = prepare(text);
  const run = letterRun(findMarkers(prepared));
  if (run.status !== "clean") return null;

  const { segments } = segmentsOf(prepared.text, run.markers);
  const last = segments[segments.length - 1];
  if (last === undefined) return null;
  const { figures } = withoutTrailingFigures(last.raw);
  if (figures.length === 0) return null;
  return { letters: run.markers.map(letterOf), figures };
}

/** O arquivo que a figura cita: `figura-p99-a0071ef5.pdf`. */
export function figureFileOf(block: string): string | null {
  return /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/.exec(block)?.[1]?.trim() ?? null;
}

/** O começo do hash do conteúdo no nome do arquivo (`a0071ef5`), por onde se acha o recorte no acervo. */
export function figureHashOf(file: string): string | null {
  return /-([0-9a-f]{8})\.[A-Za-z0-9]+$/.exec(file)?.[1] ?? null;
}

/** Toda letra com uma figura, toda figura com uma letra, e nenhuma repetida. */
export function isCompletePairing(layout: FigureLayout, pairs: readonly FigurePair[]): boolean {
  if (layout.letters.length !== layout.figures.length) return false;
  if (pairs.length !== layout.letters.length) return false;
  const letters = new Set(pairs.map((pair) => pair.letter));
  const figures = new Set(pairs.map((pair) => pair.figure));
  return (
    letters.size === pairs.length &&
    figures.size === pairs.length &&
    layout.letters.every((letter) => letters.has(letter)) &&
    pairs.every((pair) => Number.isInteger(pair.figure) && pair.figure >= 1 && pair.figure <= layout.figures.length)
  );
}

/** O JSON Schema da resposta: uma figura por letra, e a letra e a figura dentro do que existe. */
export function pairingSchema(layout: FigureLayout): Record<string, unknown> {
  const letters = [...layout.letters].sort();
  return {
    type: "object",
    properties: {
      pares: {
        type: "array",
        minItems: layout.letters.length,
        maxItems: layout.letters.length,
        items: {
          type: "object",
          properties: {
            letra: { type: "string", enum: letters },
            figura: { type: "integer", minimum: 1, maximum: layout.figures.length },
          },
          required: ["letra", "figura"],
          additionalProperties: false,
        },
      },
      confianca: { type: "number", minimum: 0, maximum: 1 },
    },
    required: ["pares", "confianca"],
    additionalProperties: false,
  };
}

/**
 * Lê a resposta da IA, com rigor: o que não for exatamente o formato — ou não fechar o
 * emparelhamento — é `null`, e `null` não muda nada. A letra sai em minúscula e sem pontuação.
 */
export function parsePairing(raw: unknown, layout: FigureLayout): FigurePairing | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const list = record["pares"];
  const confidence = record["confianca"];
  if (!Array.isArray(list)) return null;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;

  const pairs: FigurePair[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) return null;
    const letter = (item as Record<string, unknown>)["letra"];
    const figure = (item as Record<string, unknown>)["figura"];
    if (typeof letter !== "string" || typeof figure !== "number") return null;
    pairs.push({ letter: letter.trim().toLowerCase().replace(/[^a-z]/g, ""), figure });
  }
  if (!isCompletePairing(layout, pairs)) return null;
  return { pairs: [...pairs].sort((a, b) => a.letter.localeCompare(b.letter)), confidence };
}

/** O emparelhamento só vale com confiança. */
export const isConfident = (pairing: FigurePairing): boolean => pairing.confidence >= MIN_PAIRING_CONFIDENCE;

/** "a→2, b→1": o que a IA disse, em uma linha, para a revisão e o relatório. */
export const describePairs = (pairs: readonly FigurePair[]): string =>
  pairs.map((pair) => `${pair.letter}→${pair.figure}`).join(", ");

/**
 * O texto com cada figura **junto da sua letra**, e nenhuma solta no fim: o divisor lê "a) [figura]
 * b) [figura]" como subquestões com texto, sem ter de adivinhar de quem é cada figura.
 *
 * O item que já tem texto o mantém, e a figura vem logo depois dele — exceto no último, onde ela
 * vem antes: a figura que fecha o texto é, para o divisor, figura solta do fim.
 *
 * `null` quando o texto não tem a disposição que o emparelhamento supõe.
 */
export function inlineFigures(text: string, pairs: readonly FigurePair[]): string | null {
  const layout = figureLayout(text);
  if (layout === null || !isCompletePairing(layout, pairs)) return null;

  const prepared = prepare(text);
  const run = letterRun(findMarkers(prepared));
  if (run.status !== "clean") return null;
  const { intro, segments } = segmentsOf(prepared.text, run.markers);
  const figureOf = new Map(pairs.map((pair) => [pair.letter, layout.figures[pair.figure - 1] ?? ""]));

  const lastAt = segments.length - 1;
  const items = segments.map((segment, index) => {
    const body = (index === lastAt ? withoutTrailingFigures(segment.raw).rest : segment.raw).trim();
    const figure = figureOf.get(letterOf(segment.marker)) ?? "";
    const label = prepared.text.slice(segment.marker.start, segment.marker.end);
    const pieces = index === lastAt && body !== "" ? [figure, body] : [body, figure];
    return `${label}\n${pieces.filter((piece) => piece !== "").join("\n\n")}`;
  });
  return `${intro.trimEnd()}\n\n${items.join("\n\n")}`.trim();
}
