import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { stripAccents } from "../text";
import { bodyLinesOf } from "./estat-kit-morgado-ross";

/**
 * O que os dois livros de Equações Diferenciais escaneados têm em comum (Zill e Cullen; Figueiredo e Neves).
 *
 * A camada de OCR serve à **estrutura** (onde estão o título, o número do exercício, o "EXEMPLO") e à **geometria** (o recorte);
 * a matemática dela é ruído, e a visão lê o item inteiro. O que é próprio do Zill é a lista de exercícios em DUAS COLUNAS
 * pareadas (1 à esquerda, 2 à direita, 3, 4…), com problemas longos que atravessam a página: `columnBands`.
 */

/** O texto sem espaço, sem acento e em maiúsculas: o OCR do ABBYY parte as palavras dos títulos ("E X E R C ÍC IO S"). */
export const foldCompact = (text: string): string => stripAccents(text.normalize("NFC").replace(/\s+/g, "")).toUpperCase();

/** A fração das letras que são maiúsculas (os títulos do Zill vêm em caixa-alta). */
export function upperRatio(text: string): number {
  const letters = text.normalize("NFC").replace(/[^\p{L}]/gu, "");
  return letters.length === 0 ? 0 : letters.replace(/[^\p{Lu}]/gu, "").length / letters.length;
}

/** "1 . 2" / "l . l" / "7.1": os dois algarismos do número de uma seção, com o ruído do OCR (l e I por 1). */
export function sectionNumberIn(text: string): string | null {
  const compact = text.normalize("NFC").replace(/\s+/g, "").replace(/[lI|]/g, "1").replace(/[Oo]/g, "0");
  const match = /^[^A-Za-z0-9]{0,5}(\d)[.,](\d)(?=\D|$)/.exec(compact);
  return match ? `${match[1]}.${match[2]}` : null;
}

const BAND_TOP = 0.085;

interface Anchor {
  readonly draft: DraftItem;
  readonly pageNumber: number;
  /** O topo e o lado esquerdo do primeiro recorte (frações da página). */
  readonly y: number;
  readonly x: number;
  readonly exercise: boolean;
}

export interface ColumnBandOptions {
  /** A coluna da direita começa neste ponto da página, ou depois dele (fração da largura). */
  readonly rightFrom?: number;
}

/**
 * O recorte de cada exercício numa página de DUAS COLUNAS pareadas, com problemas longos de largura inteira no meio.
 *
 * A coluna da direita é a dos âncoras cujo número começa à direita de `rightFrom` da largura; a calha fica um pouco antes do
 * primeiro deles. O recorte do exercício vai do número até o âncora seguinte DA MESMA COLUNA (ou de largura inteira, que fecha as
 * duas) e fica na largura da coluna. Um exercício é "largo" quando uma linha dele atravessa a calha: o recorte ocupa a página e
 * é fechado pelo próximo âncora de qualquer coluna. O que atravessa o pé da página continua no alto da seguinte.
 *
 * Os números que o OCR não leu (os da mesma coluna saltam de 2 em 2: 3, 9 → faltam 5 e 7) viram exercícios de recorte
 * compartilhado: a faixa entre os dois âncoras da coluna, e cada um pede a sua leitura pelo número.
 */
export function columnBands(drafts: readonly DraftItem[], pages: readonly PageModel[], options: ColumnBandOptions = {}): DraftItem[] {
  const rightFrom = options.rightFrom ?? 0.42;
  const pageOf = new Map(pages.map((page) => [page.pageNumber, page]));

  const anchors: Anchor[] = [];
  for (const draft of drafts) {
    if (draft.kind === "FIGURE" || draft.regions.length === 0) continue;
    const first = draft.regions[0]!;
    const page = pageOf.get(first.pageNumber);
    if (!page) continue;
    // O lugar do âncora é o da linha que o abre (o recorte das linhas de duas colunas intercaladas não diz onde o item começa).
    const head = draft.lines[0];
    const own = head && head.pageNumber === first.pageNumber ? { x: head.x0 / page.width, y: head.y0 / page.height } : { x: first.box.x, y: first.box.y };
    anchors.push({ draft, pageNumber: first.pageNumber, y: own.y, x: own.x, exercise: draft.kind === "EXERCISE" });
  }
  const byPage = new Map<number, Anchor[]>();
  for (const anchor of anchors) byPage.set(anchor.pageNumber, [...(byPage.get(anchor.pageNumber) ?? []), anchor]);

  const bodyEnd = (pageNumber: number): number => {
    const page = pageOf.get(pageNumber);
    const body = page ? bodyLinesOf(page) : [];
    return body.length === 0 || !page ? 0.93 : Math.min(0.95, Math.max(...body.map((line) => line.y1)) / page.height + 0.015);
  };

  const region = (pageNumber: number, x0: number, x1: number, y0: number, y1: number, role: "PRIMARY" | "CONTINUATION"): ProposedRegion => ({
    pageNumber,
    box: { x: Math.max(0, x0), y: Math.max(0, y0), width: Math.max(0.05, Math.min(1, x1) - Math.max(0, x0)), height: Math.max(0.012, y1 - Math.max(0, y0)) },
    role,
  });

  /** Calha e o lado de cada âncora de exercício, por página. */
  interface Geometry {
    readonly gutter: number | null;
    readonly side: Map<DraftItem, "L" | "R" | "W">;
  }
  const geometry = new Map<number, Geometry>();
  for (const [pageNumber, list] of byPage) {
    const page = pageOf.get(pageNumber)!;
    const rights = list.filter((anchor) => anchor.exercise && anchor.x > rightFrom);
    const gutter = rights.length === 0 ? null : Math.min(...rights.map((anchor) => anchor.x)) - 0.014;
    const side = new Map<DraftItem, "L" | "R" | "W">();
    const sorted = [...list].sort((a, b) => a.y - b.y);
    for (const [index, anchor] of sorted.entries()) {
      if (!anchor.exercise) {
        side.set(anchor.draft, "W");
        continue;
      }
      if (gutter === null) {
        side.set(anchor.draft, "W");
        continue;
      }
      if (anchor.x > rightFrom) {
        side.set(anchor.draft, "R");
        continue;
      }
      // Largo: alguma linha entre este âncora e o próximo da mesma coluna atravessa a calha.
      const next = sorted.slice(index + 1).find((other) => other.y > anchor.y + 0.004 && (!other.exercise || other.x <= rightFrom));
      const limit = next ? next.y : 1;
      const crosses = page.lines.some((line) => {
        const y = line.y0 / page.height;
        return y >= anchor.y - 0.004 && y < limit - 0.004 && line.x0 / page.width < gutter - 0.02 && line.x1 / page.width > gutter + 0.04;
      });
      side.set(anchor.draft, crosses ? "W" : "L");
    }
    geometry.set(pageNumber, { gutter, side });
  }

  const result: DraftItem[] = [];
  for (const draft of drafts) {
    if (draft.kind !== "EXERCISE" || draft.regions.length === 0) {
      result.push(draft);
      continue;
    }
    const first = draft.regions[0]!;
    const pageNumber = first.pageNumber;
    const page = pageOf.get(pageNumber)!;
    const geo = geometry.get(pageNumber)!;
    const mine = byPage.get(pageNumber) ?? [];
    const side = geo.side.get(draft) ?? "W";
    const gutter = geo.gutter;
    const self = mine.find((anchor) => anchor.draft === draft)!;
    const below = mine
      .filter((other) => other.draft !== draft && other.y > self.y + 0.004)
      .filter((other) => {
        if (side === "W") return true;
        const otherSide = geo.side.get(other.draft) ?? "W";
        return otherSide === "W" || otherSide === side;
      })
      .map((other) => other.y);
    const following = below.length === 0 ? undefined : Math.min(...below);
    const end = following !== undefined ? following - 0.002 : bodyEnd(pageNumber);
    const start = self.y - 0.006;
    const x0 = side === "R" && gutter !== null ? gutter : side === "L" ? Math.max(0.02, self.x - 0.025) : 0.03;
    const x1 = side === "L" && gutter !== null ? gutter + 0.006 : 0.97;
    const regions: ProposedRegion[] = [region(pageNumber, x0, x1, start, end, "PRIMARY")];
    // O problema largo que chega ao pé da página continua no alto da seguinte, até o primeiro âncora de lá.
    if (side === "W" && following === undefined) {
      const nextNumber = pageNumber + 1;
      const nextPage = pageOf.get(nextNumber);
      if (nextPage && end > 0.8) {
        const tops = (byPage.get(nextNumber) ?? []).map((anchor) => anchor.y);
        const top = tops.length === 0 ? bodyEnd(nextNumber) : Math.min(...tops) - 0.002;
        const lines = bodyLinesOf(nextPage).filter((line) => line.y0 / nextPage.height < top);
        if (top - BAND_TOP > 0.03 && lines.length >= 1) regions.push(region(nextNumber, 0.03, 0.97, BAND_TOP, top, "CONTINUATION"));
      }
    }
    result.push({ ...draft, regions });
  }

  // Os números que o OCR não leu: a faixa entre dois âncoras da mesma coluna, que saltam de 2 em 2.
  const final: DraftItem[] = [];
  const used = new Set(result.map((draft) => draft.key));
  for (let index = 0; index < result.length; index++) {
    const original = drafts[index]!;
    const draft = result[index]!;
    final.push(draft);
    if (draft.kind !== "EXERCISE" || draft.regions.length === 0 || draft.number === null) continue;
    const pageNumber = original.regions[0]!.pageNumber;
    const geo = geometry.get(pageNumber);
    const own = geo?.side.get(original);
    // Os dois da mesma coluna, consecutivos na página.
    const mine = (byPage.get(pageNumber) ?? []).filter((anchor) => anchor.exercise && geo?.side.get(anchor.draft) === own).sort((a, b) => a.y - b.y);
    const at = mine.findIndex((anchor) => anchor.draft === original);
    const next = at >= 0 ? mine[at + 1] : undefined;
    if ((own !== "L" && own !== "R") || next?.draft.number == null) continue;
    const a = Number.parseInt(draft.number, 10);
    const b = Number.parseInt(next.draft.number, 10);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b - a < 4 || (b - a) % 2 !== 0) continue;
    const gaps = (b - a) / 2 - 1;
    if (gaps > 6) continue;
    const mineRegion = draft.regions[0]!;
    const top = mineRegion.box.y + Math.min(0.025, mineRegion.box.height * 0.5);
    const bottom = next.y - 0.002;
    if (bottom - top < 0.02) continue;
    for (let k = 1; k <= gaps; k++) {
      const number = a + 2 * k;
      const group = draft.key.split(":")[1] ?? "";
      const key = `QUESTION:${group}:${number}`;
      if (used.has(key)) continue;
      used.add(key);
      final.push({
        ...draft,
        key,
        number: String(number),
        originalLabel: `${number}.`,
        text: "",
        lines: [],
        regions: [{ ...mineRegion, box: { ...mineRegion.box, y: top, height: bottom - top }, role: "PRIMARY" }],
        confidence: 0.5,
        evidence: ["o número não foi lido pelo OCR: a faixa entre dois exercícios da mesma coluna, que saltam de 2 em 2"],
        metadata: { ...draft.metadata, numberInferred: 1 },
      });
    }
  }
  return final;
}

/** A linha de uma página que fica no alto (cabeçalho corrente), para o `prepare` tirar. */
export const isRunningHead = (line: TextLine, page: PageModel, pattern: RegExp): boolean => line.y0 < page.height * 0.12 && pattern.test(line.text.normalize("NFC"));

/** O recorte de uma faixa de largura inteira (a página inteira de um bloco, para a visão). */
export const fullWidth = (page: PageModel, y0: number, y1: number) => toNormalizedBox({ x0: page.width * 0.03, x1: page.width * 0.97, y0, y1 }, page);
