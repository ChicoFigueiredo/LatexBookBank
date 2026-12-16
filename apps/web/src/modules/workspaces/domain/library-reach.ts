/**
 * O alcance de uma biblioteca: de quais bibliotecas ela mostra os livros (ADR 0024).
 *
 * Uma biblioteca mostra os livros de que é a origem, os compartilhados com ela e tudo o que as
 * bibliotecas que ela inclui mostram — e a inclusão passa adiante. O alcance é, então, a própria
 * biblioteca mais todas as que se alcançam descendo pelas inclusões. Um livro aparece na biblioteca
 * quando a origem dele **ou** um dos compartilhamentos dele cai no alcance.
 *
 * Função pura sobre as arestas: a tabela de inclusões é pequena (uma linha por "A inclui B"), e
 * carregá-la inteira para resolver aqui sai mais simples e mais testável do que uma consulta
 * recursiva no banco.
 */

/** "A inclui B": `parentId` mostra o que `childId` mostra. */
export interface InclusionEdge {
  readonly parentId: string;
  readonly childId: string;
}

/**
 * A biblioteca e todas as que ela alcança pelas inclusões, a própria primeiro e depois em largura,
 * sem repetir. A ordem importa para quem exibe: a biblioteca incluída diretamente vem antes da que
 * só se alcança por ela.
 */
export function reachOf(workspaceId: string, edges: readonly InclusionEdge[]): readonly string[] {
  const children = childrenByParent(edges);
  const seen = new Set<string>([workspaceId]);
  const order: string[] = [workspaceId];

  for (let i = 0; i < order.length; i += 1) {
    for (const child of children.get(order[i]!) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      order.push(child);
    }
  }

  return order;
}

/**
 * Por qual biblioteca incluída **diretamente** cada biblioteca do alcance chega.
 *
 * É o que o selo da estante mostra: em Matemática Superior, um livro de EDO aparece como "⊂ EDO"
 * mesmo que EDO o receba por uma terceira biblioteca. A própria biblioteca não entra no mapa.
 */
export function entryPointsOf(
  workspaceId: string,
  edges: readonly InclusionEdge[],
): ReadonlyMap<string, string> {
  const children = childrenByParent(edges);
  const entry = new Map<string, string>();
  const queue: string[] = [];

  for (const child of children.get(workspaceId) ?? []) {
    if (child === workspaceId || entry.has(child)) continue;
    entry.set(child, child);
    queue.push(child);
  }

  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]!;
    for (const child of children.get(current) ?? []) {
      if (child === workspaceId || entry.has(child)) continue;
      entry.set(child, entry.get(current)!);
      queue.push(child);
    }
  }

  return entry;
}

/**
 * Incluir `childId` em `parentId` fecharia um laço?
 *
 * Fecha quando a filha já alcança a mãe — incluí-la faria a mãe alcançar a si mesma, e o alcance
 * deixaria de ter fundo. Incluir a si mesma é o laço mais curto.
 */
export function wouldCloseLoop(
  parentId: string,
  childId: string,
  edges: readonly InclusionEdge[],
): boolean {
  return reachOf(childId, edges).includes(parentId);
}

function childrenByParent(edges: readonly InclusionEdge[]): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    const list = children.get(edge.parentId);
    if (list) list.push(edge.childId);
    else children.set(edge.parentId, [edge.childId]);
  }
  return children;
}
