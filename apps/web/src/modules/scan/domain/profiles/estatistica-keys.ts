import type { DraftItem } from "../capture-profile";

/**
 * As chaves estáveis dos livros de Estatística.
 *
 * O percurso genérico nomeia o item pela página e pela linha (`QUESTION:44:p44-l12`), e a chave muda se o PDF muda de
 * paginação. Aqui cada perfil dá a chave pelo **endereço do livro** — capítulo.seção + número, mais a letra da
 * subquestão —, que é a mesma em qualquer recaptura e é o que liga a resposta ao exercício:
 *
 * - `CHAPTER:3`, `SECTION:3.2`, `SUBSECTION:3.2.1`, `GROUP:3.8` (Problemas e Complementos do capítulo 3);
 * - `QUESTION:3.8:17` é o problema 17 do bloco 3.8, e `QUESTION:3.8:17.a` a letra (a) dele;
 * - `EXAMPLE:3.6` é o "Exemplo 3.6"; `CONTENT:<pai>:<k>` e `FIGURE:<pai>:<k>` numeram o que não tem rótulo, dentro do pai.
 */
export interface KeyContext {
  readonly parent: DraftItem | null;
  /** A chave nova do pai, já carimbada. */
  readonly parentKey: string | null;
  /** A ordem do item entre os irmãos do mesmo tipo. */
  readonly ordinal: number;
}

export function restampKeys(drafts: readonly DraftItem[], keyOf: (draft: DraftItem, at: KeyContext) => string): DraftItem[] {
  const used = new Set<string>();
  const counters = new Map<string, number>();
  // O pai de um item é o último rascunho de chave igual à dele que vem **antes** (um trecho partido repete a chave).
  const latest = new Map<string, number>();
  const keys: string[] = [];
  const parents: (number | null)[] = [];

  drafts.forEach((draft, index) => {
    const parentIndex = draft.parentKey === null ? null : (latest.get(draft.parentKey) ?? null);
    parents.push(parentIndex);
    const parent = parentIndex === null ? null : drafts[parentIndex]!;
    const parentKey = parentIndex === null ? null : keys[parentIndex]!;
    const scope = `${parentKey ?? ""}|${draft.kind}`;
    const ordinal = (counters.get(scope) ?? 0) + 1;
    counters.set(scope, ordinal);
    const base = keyOf(draft, { parent, parentKey, ordinal });
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    keys.push(key);
    latest.set(draft.key, index);
  });
  return drafts.map((draft, index) => ({ ...draft, key: keys[index]!, parentKey: parents[index] === null ? null : keys[parents[index]!]! }));
}
