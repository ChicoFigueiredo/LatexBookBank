import type { BuiltItem, MathItem, TreeRow } from "./item";

/**
 * O Retrato do Livro de um capítulo, no layout do `fatiar.py` do Math Derive: um arquivo por seção
 * (`fonte/secoes/capNN-sRR.json`) e o `indice.json`, atualizado só no capítulo enviado.
 */

export interface PortraitSection {
  readonly id: string;
  readonly capitulo: string;
  readonly rotulo: string;
  readonly titulo: string | null;
  readonly itens: readonly MathItem[];
}

export interface PortraitChapter {
  readonly num: number;
  readonly titulo: string;
  readonly secoes: readonly {
    readonly id: string;
    readonly rotulo: string;
    readonly titulo: string | null;
    readonly itens: readonly Pick<MathItem, "id" | "tipo" | "hash">[];
  }[];
}

export interface Portrait {
  readonly chapter: PortraitChapter;
  readonly sections: readonly PortraitSection[];
}

export interface PortraitIndex {
  readonly livro: string;
  readonly capitulos: readonly PortraitChapter[];
}

export const chapterSlug = (chapter: number): string => `cap${String(chapter).padStart(2, "0")}`;

/** `items` são os do capítulo, na ordem da leitura (`buildItems(rows, { onlyChapter })`). */
export function buildPortrait(rows: readonly TreeRow[], chapter: number, items: readonly BuiltItem[]): Portrait {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ancestor = (nodeId: string, kind: string): TreeRow | undefined => {
    let row = byId.get(nodeId);
    while (row !== undefined && row.kind !== kind) row = row.parentId === null ? undefined : byId.get(row.parentId);
    return row;
  };

  const sections = new Map<string, PortraitSection & { itens: MathItem[] }>();
  let title = String(chapter);
  for (const built of items) {
    const chapterRow = ancestor(built.nodeId, "CHAPTER");
    if (chapterRow) title = [chapterRow.originalLabel, chapterRow.title].filter(Boolean).join(" ");
    const id = built.item.id.split(".")[0] as string;
    let section = sections.get(id);
    if (section === undefined) {
      const row = ancestor(built.nodeId, "SECTION");
      section = { id, capitulo: title, rotulo: (row?.originalLabel ?? "").trim(), titulo: row?.title ?? null, itens: [] };
      sections.set(id, section);
    }
    section.itens.push(built.item);
  }

  const list = [...sections.values()];
  return {
    sections: list,
    chapter: {
      num: chapter,
      titulo: title,
      secoes: list.map((s) => ({
        id: s.id,
        rotulo: s.rotulo,
        titulo: s.titulo,
        itens: s.itens.map((i) => ({ id: i.id, tipo: i.tipo, hash: i.hash })),
      })),
    },
  };
}

/** O índice do livro com o capítulo trocado (ou incluído), os outros como estavam. */
export function mergeIndex(previous: PortraitIndex | null, livro: string, chapter: PortraitChapter): PortraitIndex {
  const others = (previous?.capitulos ?? []).filter((c) => c.num !== chapter.num);
  return { livro: previous?.livro ?? livro, capitulos: [...others, chapter].sort((a, b) => a.num - b.num) };
}

/** O JSON como o Python do Math Derive o grava (`indent=1`, sem escapar acento, com `\n` no fim). */
export const toRepositoryJson = (value: unknown): string => `${JSON.stringify(value, null, 1)}\n`;
