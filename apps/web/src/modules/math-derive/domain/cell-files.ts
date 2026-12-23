import { parseItemCells, type Expected, type MathCell } from "./cell";
import type { ItemSource, SourceCell } from "./chapter-notebook";

/**
 * Células que estão em arquivo, e não no banco: a `transcricao.json` (formato 2.3, por item) ou a
 * `resultados.json` (4.3, por célula) de uma rodada do Math Derive. Servem para comparar o notebook
 * do LBB com um que já existe, e para rodar de novo sem IA.
 */
export function parseCellSources(texts: readonly string[]): Map<string, ItemSource> {
  const out = new Map<string, SourceCell[]>();
  const add = (item: string, cell: SourceCell): void => void out.set(item, [...(out.get(item) ?? []), cell]);
  for (const text of texts) {
    const list = JSON.parse(text) as Record<string, unknown>[];
    if (list.every((entry) => typeof entry["chave"] === "string")) {
      for (const row of list) {
        add(row["item"] as string, {
          chave: row["chave"] as string,
          cell: {
            papel: "calculo",
            unicode: row["unicode"] as string,
            latex: (row["latex"] ?? row["unicode"]) as string,
            esperado: (row["esperado"] ?? null) as Expected | null,
            origem: "",
            ...(typeof row["suspeita"] === "string" ? { suspeita: row["suspeita"] } : {}),
          },
        });
      }
      continue;
    }
    const { items } = parseItemCells(text, list.map((entry) => entry["id"] as string));
    for (const item of items) {
      let calc = 0;
      item.celulas.forEach((cell: MathCell, position) => {
        const suffix = cell.papel === "calculo" ? `${(calc += 1)}` : `t${position}`;
        add(item.id, { chave: `${item.id}#${suffix}`, cell });
      });
    }
  }
  return new Map([...out].map(([id, cells]) => [id, { itemHash: null, cells }]));
}
