import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";

const CAPTION = /^\S{0,6}\s?Figura\s*[\dlI|]/iu;

interface Found {
  readonly draft: DraftItem;
  readonly page: number;
  readonly y: number;
}

/**
 * Os exercícios de uma lista em duas colunas voltam à ordem numérica (1, 2, 3…), e não à da leitura (1, 3, 5… da esquerda e 2, 4, 6…
 * da direita): cada lugar que um exercício do grupo ocupava recebe o seguinte número.
 */
export function sortExercises(drafts: readonly DraftItem[]): DraftItem[] {
  const result = [...drafts];
  const slots = new Map<string | null, number[]>();
  drafts.forEach((draft, index) => {
    if (draft.kind === "EXERCISE") slots.set(draft.parentKey, [...(slots.get(draft.parentKey) ?? []), index]);
  });
  for (const indexes of slots.values()) {
    const sorted = indexes.map((index) => drafts[index]!).sort((a, b) => Number.parseInt(a.number ?? "0", 10) - Number.parseInt(b.number ?? "0", 10));
    indexes.forEach((index, position) => {
      result[index] = sorted[position]!;
    });
  }
  return result;
}

/**
 * As figuras pelas legendas ("Figura 2.1"): os dois livros de Equações Diferenciais escaneados são imagem (a camada de OCR não
 * tem desenho vetorial nem imagem embutida para o motor genérico achar), mas a legenda fica logo ABAIXO da figura, no centro ou
 * ao lado de outra. A figura é a faixa sem texto corrido entre a última linha de texto acima e a legenda; duas legendas na mesma
 * altura repartem a largura ao meio. O que a camada leu dentro do desenho (rótulos de eixo) é curto e não conta como texto corrido.
 *
 * A figura entra na ordem de leitura, logo depois do item que a precede na página, e é filha dele (ou do pai dele, se o item não
 * aceita figura).
 */
export function captionFigures(drafts: readonly DraftItem[], pages: readonly PageModel[], canContain: (kind: DraftItem["kind"]) => boolean): DraftItem[] {
  const found: Found[] = [];
  for (const page of pages) {
    const captions = page.lines.filter((line) => line.text.trim().length <= 45 && CAPTION.test(line.text.trim().normalize("NFC")) && line.y0 > page.height * 0.1);
    if (captions.length === 0) continue;
    const rows: TextLine[][] = [];
    for (const caption of [...captions].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
      const row = rows.find((candidate) => Math.abs(candidate[0]!.y0 - caption.y0) < Math.max(10, page.height * 0.01));
      if (row) row.push(caption);
      else rows.push([caption]);
    }
    for (const row of rows) {
      row.sort((a, b) => a.x0 - b.x0);
      row.forEach((caption, index) => {
        const center = (caption.x0 + caption.x1) / 2;
        const left = index === 0 ? page.width * 0.04 : ((row[index - 1]!.x0 + row[index - 1]!.x1) / 2 + center) / 2;
        const right = index === row.length - 1 ? page.width * 0.96 : ((row[index + 1]!.x0 + row[index + 1]!.x1) / 2 + center) / 2;
        const text = page.lines.filter((line) => line.y1 < caption.y0 - page.height * 0.02 && line.text.trim().length >= 25 && line.x1 > left && line.x0 < right);
        const top = Math.max(page.height * 0.08, text.reduce((max, line) => Math.max(max, line.y1), 0) + page.height * 0.004);
        const bottom = caption.y0 - page.height * 0.002;
        if (bottom - top < page.height * 0.05) return;
        const label = caption.text.trim().normalize("NFC").replace(/^\S{0,6}\s?(?=Figura)/i, "").replace(/\s+/g, " ");
        found.push({
          page: page.pageNumber,
          y: top,
          draft: {
            key: `FIGURE:p${page.pageNumber}:${Math.round(top)}${row.length > 1 ? `:${index + 1}` : ""}`,
            parentKey: null,
            kind: "FIGURE",
            originalLabel: label,
            number: null,
            title: label,
            pageNumber: page.pageNumber,
            printedPage: null,
            regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox({ x0: left, x1: right, y0: top, y1: bottom }, page), role: "ILLUSTRATION" }],
            text: label,
            latex: null,
            needsMath: false,
            confidence: 0,
            confidenceParts: { layout: 0.75, pattern: 0.9 },
            evidence: ["legenda logo abaixo de um trecho sem texto corrido", `legenda "${label}"`],
            metadata: { figureKind: "raster", widthFraction: Math.round(Math.min(1, (right - left) / page.width) * 100) / 100 },
            lines: [],
          },
        });
      });
    }
  }
  if (found.length === 0) return [...drafts];

  // Cada figura entra depois do último item que começa antes dela (página e altura), e é filha dele ou do pai dele.
  const startOf = (draft: DraftItem): { page: number; y: number } => {
    const region = draft.regions[0];
    const page = pages.find((entry) => entry.pageNumber === (region?.pageNumber ?? draft.pageNumber));
    return { page: region?.pageNumber ?? draft.pageNumber, y: region && page ? region.box.y * page.height : 0 };
  };
  const before = (a: { page: number; y: number }, b: { page: number; y: number }) => a.page < b.page || (a.page === b.page && a.y <= b.y);
  const placed = drafts.map((draft) => ({ draft, at: startOf(draft) }));
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const used = new Set(drafts.map((draft) => draft.key));
  const parentFor = (position: { page: number; y: number }): string | null => {
    let owner: DraftItem | null = null;
    for (const entry of placed) if (entry.draft.kind !== "FIGURE" && before(entry.at, position)) owner = entry.draft;
    while (owner && !canContain(owner.kind)) owner = owner.parentKey ? (byKey.get(owner.parentKey) ?? null) : null;
    return owner?.key ?? null;
  };
  const withParent = (figure: Found): DraftItem => {
    let key = figure.draft.key;
    for (let n = 2; used.has(key); n++) key = `${figure.draft.key}#${n}`;
    used.add(key);
    return { ...figure.draft, key, parentKey: parentFor(figure) };
  };

  const figures = [...found].sort((a, b) => a.page - b.page || a.y - b.y);
  const out: DraftItem[] = [];
  let next = 0;
  for (const entry of placed) {
    while (next < figures.length && !before(entry.at, figures[next]!)) out.push(withParent(figures[next++]!));
    out.push(entry.draft);
  }
  while (next < figures.length) out.push(withParent(figures[next++]!));
  return out;
}
