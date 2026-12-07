import type { NormalizedBox } from "@/shared/geometry/normalized-box";

/**
 * A captura aditiva: levar ao acervo só o que falta de um livro já capturado.
 *
 * Nasceu nos vols. 9 e 10 do *Fundamentos*, cujos exercícios 1000 em diante (e as resoluções e
 * respostas deles) ficaram de fora porque o perfil só lia número de três algarismos. Varrer o
 * livro de novo e aprovar duplicaria 2 mil questões; o que se quer é uma varredura só das
 * páginas finais, em que **só** o exercício que falta (com o que é dele) segue para a aprovação, e
 * o capítulo, a seção e o bloco de exercícios por onde ele passa são os que já estão no acervo.
 *
 * Tudo aqui é puro: recebe a proposta e o que o acervo tem, e devolve decisões.
 */

/** O que a seleção precisa saber de um item da proposta. */
export interface AdditiveItem {
  readonly key: string;
  readonly kind: string;
  readonly parentKey: string | null;
  readonly number: string | null;
  readonly regions: readonly { readonly pageNumber: number; readonly box: NormalizedBox }[];
}

export interface AdditiveSelection {
  /** Os itens que seguem para a aprovação: o exercício que falta, o que é dele e a resposta dele. */
  readonly keep: ReadonlySet<string>;
  /** Os títulos por onde esses itens passam: o acervo já os tem, e a aprovação os usa como pai. */
  readonly ancestors: ReadonlySet<string>;
}

export interface AdditiveOptions {
  /** O tipo que é o item principal: `EXERCISE` no livro de questões, `RESOLUTION` no de resoluções. */
  readonly rootKind: string;
  /** O tipo da resposta do mesmo número (`ANSWER`), quando o livro a traz. */
  readonly answerKind: string | null;
  /** O primeiro número que entra. */
  readonly from: number;
  /** Os números que o acervo já tem: não entram de novo. */
  readonly existing: ReadonlySet<string>;
}

const numeric = (item: AdditiveItem): number | null => {
  const value = item.number === null ? Number.NaN : Number.parseInt(item.number, 10);
  return Number.isFinite(value) ? value : null;
};

export function selectAdditive(items: readonly AdditiveItem[], options: AdditiveOptions): AdditiveSelection {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const children = new Map<string, AdditiveItem[]>();
  for (const item of items) {
    if (item.parentKey === null) continue;
    children.set(item.parentKey, [...(children.get(item.parentKey) ?? []), item]);
  }
  const descendants = (item: AdditiveItem): AdditiveItem[] =>
    (children.get(item.key) ?? []).flatMap((child) => [child, ...descendants(child)]);

  const roots = items.filter((item) => {
    const value = numeric(item);
    return item.kind === options.rootKind && value !== null && value >= options.from && !options.existing.has(String(value));
  });
  const wanted = new Set(roots.map((item) => numeric(item)));
  const answers =
    options.answerKind === null
      ? []
      : items.filter((item) => item.kind === options.answerKind && wanted.has(numeric(item)));

  const keep = new Set<string>();
  for (const root of [...roots, ...answers]) {
    keep.add(root.key);
    for (const child of descendants(root)) keep.add(child.key);
  }

  const ancestors = new Set<string>();
  for (const root of roots) {
    let parent = root.parentKey === null ? undefined : byKey.get(root.parentKey);
    while (parent) {
      ancestors.add(parent.key);
      parent = parent.parentKey === null ? undefined : byKey.get(parent.parentKey);
    }
  }
  return { keep, ancestors };
}

/** O tipo de nó do acervo que cada tipo de título da proposta vira. */
const NODE_OF: Readonly<Record<string, string>> = {
  CHAPTER: "CHAPTER",
  SECTION: "SECTION",
  SUBSECTION: "SUBSECTION",
  EXERCISE_GROUP: "QUESTION_GROUP",
};

export interface LinkableNode {
  readonly id: string;
  readonly kind: string;
}

export interface LinkableAnchor {
  readonly nodeId: string;
  readonly pageNumber: number;
  readonly box: NormalizedBox;
}

/** A tolerância do "mesmo lugar": a âncora do título é a do mesmo texto, lido pela mesma regra. */
const SAME_SPOT_Y = 0.01;
const SAME_SPOT_X = 0.02;

/**
 * O nó do acervo que é cada título: do mesmo tipo e com a âncora no mesmo lugar da mesma página.
 * `missing` são os títulos que o acervo não tem — a aprovação os cria, e quem roda confere.
 */
export function linkToExisting(
  structure: readonly AdditiveItem[],
  nodes: readonly LinkableNode[],
  anchors: readonly LinkableAnchor[],
): { readonly linked: ReadonlyMap<string, string>; readonly missing: readonly string[] } {
  const kindOf = new Map(nodes.map((node) => [node.id, node.kind]));
  const linked = new Map<string, string>();
  const missing: string[] = [];
  for (const item of structure) {
    const wantedKind = NODE_OF[item.kind];
    const region = item.regions[0];
    const found =
      wantedKind === undefined || region === undefined
        ? undefined
        : anchors
            .filter(
              (anchor) =>
                kindOf.get(anchor.nodeId) === wantedKind &&
                anchor.pageNumber === region.pageNumber &&
                Math.abs(anchor.box.y - region.box.y) <= SAME_SPOT_Y &&
                Math.abs(anchor.box.x - region.box.x) <= SAME_SPOT_X,
            )
            .sort((a, b) => Math.abs(a.box.y - region.box.y) - Math.abs(b.box.y - region.box.y))[0];
    if (found) linked.set(item.key, found.nodeId);
    else missing.push(item.key);
  }
  return { linked, missing };
}

/** O começo de uma linha de resposta de quatro algarismos: "1000." ou "1 000.". */
const FIRST_EXTRA_ANSWER = /(?:^|\n)[ \t]*1 ?000\./;

/**
 * A resposta do 999 sem as que a engoliram: o texto vai até o primeiro "1000." no começo de linha.
 * O que vem depois — as respostas de 1000 em diante e as figuras que o acompanham — é das questões
 * novas. Sem a marca, o texto fica como está.
 */
export function cleanAnswer999(answerLatex: string): string {
  const at = answerLatex.search(FIRST_EXTRA_ANSWER);
  return at < 0 ? answerLatex : answerLatex.slice(0, at).trimEnd();
}

const FIGURE_BLOCK = /\\begin\{figure\}(?:(?!\\end\{figure\})[\s\S])*?\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}[\s\S]*?\\end\{figure\}/g;

/** Os blocos `figure` do LaTeX, com o nome do arquivo que cada um inclui. */
export function figureBlocksOf(latex: string): { readonly name: string; readonly block: string }[] {
  return [...latex.matchAll(FIGURE_BLOCK)].map((match) => ({ name: match[1]!, block: match[0] }));
}

/** O LaTeX sem os blocos de figura dos arquivos dados; o resto do texto fica, com as linhas em branco juntas. */
export function withoutForeignFigures(latex: string, names: ReadonlySet<string>): string {
  return latex
    .replace(FIGURE_BLOCK, (block, name: string) => (names.has(name) ? "" : block))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
