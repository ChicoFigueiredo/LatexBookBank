import type { DraftItem } from "../capture-profile";

/**
 * A matriz de recompensas (a forma estratégica) do *Teoria dos Jogos* de Fiani: a grade é da camada de OCR (cada célula no lugar
 * certo, ver `tables.ts`), mas o OCR escreve o zero como "O" ("O, 10"), separa o menos do número ("- 1, 2") e solta espaço
 * dentro do par ("1 , 2"). A célula que é um par de recompensas é normalizada aqui, antes de a aprovação juntá-la à leitura da
 * visão (`tableLatex`): "O, 10" vira "0, 10", "- 1, - 1" vira "-1, -1".
 */

const NUMBER = String.raw`[-−–]?\s*[\dOo]+(?:[.,]\d+)?(?:\s*/\s*\d+)?`;
const PAYOFF = new RegExp(String.raw`^\s*\(?\s*(${NUMBER})\s*,\s*(${NUMBER})\s*\)?\s*$`);

const fixNumber = (raw: string): string => raw.replace(/[−–]/g, "-").replace(/-\s+/g, "-").replace(/[Oo]/g, "0").replace(/\s+/g, "");

/** A célula "O, 10" → "0, 10"; o que não é um par de recompensas fica como está. */
export function normalizePayoffCell(cell: string): string {
  const found = PAYOFF.exec(cell);
  if (!found || !/\d/.test(`${found[1]}${found[2]}`)) return cell;
  const open = /^\s*\(/.test(cell) ? "(" : "";
  const close = /\)\s*$/.test(cell) ? ")" : "";
  return `${open}${fixNumber(found[1]!)}, ${fixNumber(found[2]!)}${close}`;
}

export function fianiPayoffTable(draft: DraftItem): DraftItem {
  const rows = draft.metadata["tableRows"];
  if (draft.kind !== "FIGURE" || !Array.isArray(rows)) return draft;
  const fixed = rows.map((row) => String(row).split("\t").map(normalizePayoffCell).join("\t"));
  if (fixed.every((row, index) => row === String(rows[index]))) return draft;
  return { ...draft, metadata: { ...draft.metadata, tableRows: fixed, payoffNormalized: 1 }, evidence: [...draft.evidence, "matriz de recompensas: o OCR leu o zero como O e separou o menos do número"] };
}
