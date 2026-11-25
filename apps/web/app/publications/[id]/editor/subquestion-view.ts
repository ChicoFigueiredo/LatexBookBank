import type { TreeNodeDto } from "@modules/document-tree/application/get-publication-tree";
import type { PreviewSubquestionSource } from "@modules/preview/domain/build-preview-model";
import "@modules/questions/domain/plugins";
import { visibleOptions } from "@modules/questions/domain/question-type-plugin";
import { canHaveChild } from "@modules/document-tree/domain/tree-mutations";

/**
 * A subquestão vista da lista achatada da árvore (ADR 0012).
 *
 * O DTO da árvore não expõe `parentId` (auditoria §40), e não precisa: a lista vem em pré-ordem com
 * `depth`, então o pai é o nó anterior de profundidade menor e a descendência é o bloco contíguo
 * depois do nó. Estas funções são essa leitura, num lugar só, para o editor, o preview e o
 * arrastar não a reescreverem cada um do seu jeito.
 */

/** O índice do pai de `nodes[index]`, ou `-1` na raiz. */
export function parentIndexOf(nodes: readonly TreeNodeDto[], index: number): number {
  const depth = nodes[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i--) {
    if ((nodes[i]?.depth ?? 0) < depth) return i;
  }
  return -1;
}

/** O id do pai do nó, ou `null` na raiz (ou se o nó não existe). */
export function parentIdOf(nodes: readonly TreeNodeDto[], nodeId: string): string | null {
  const index = nodes.findIndex((node) => node.id === nodeId);
  if (index < 0) return null;
  const parent = parentIndexOf(nodes, index);
  return parent < 0 ? null : (nodes[parent]?.id ?? null);
}

/** Os índices dos filhos diretos de `nodes[index]`. */
function childIndexes(nodes: readonly TreeNodeDto[], index: number): readonly number[] {
  const depth = nodes[index]?.depth ?? 0;
  const out: number[] = [];
  for (let i = index + 1; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || node.depth <= depth) break;
    if (node.depth === depth + 1) out.push(i);
  }
  return out;
}

/**
 * O caminho de rótulos de uma subquestão: `Questão 3 › a)`, e `Questão 3 › a) › II.` na neta.
 *
 * `null` quando o nó não é subquestão. O primeiro elemento é o título da questão que abre a
 * cadeia — a que **não** é filha de questão.
 */
export function subquestionPath(
  nodes: readonly TreeNodeDto[],
  nodeId: string,
): readonly string[] | null {
  const index = nodes.findIndex((node) => node.id === nodeId);
  const node = nodes[index];
  if (!node || node.subquestionLabel === null) return null;

  const path: string[] = [node.subquestionLabel];
  let cursor = parentIndexOf(nodes, index);
  while (cursor >= 0) {
    const ancestor = nodes[cursor];
    if (!ancestor) break;
    if (ancestor.subquestionLabel === null) {
      path.unshift(ancestor.title);
      break;
    }
    path.unshift(ancestor.subquestionLabel);
    cursor = parentIndexOf(nodes, cursor);
  }
  return path;
}

/** O id da questão que abre a cadeia de subquestões do nó (ele mesmo, se não é subquestão). */
export function rootQuestionIdOf(nodes: readonly TreeNodeDto[], nodeId: string): string {
  let index = nodes.findIndex((node) => node.id === nodeId);
  while (index >= 0 && nodes[index]?.subquestionLabel !== null) {
    const parent = parentIndexOf(nodes, index);
    if (parent < 0) break;
    index = parent;
  }
  return nodes[index]?.id ?? nodeId;
}

/**
 * As subquestões de um nó no formato que o preview rápido lê, em qualquer profundidade.
 *
 * Vazio quando o nó não tem filhas. O texto é o **salvo** (o da árvore): só o campo que está aberto
 * no editor tem rascunho, e ele entra pelo `source` do próprio pai.
 */
export function previewSubquestionsOf(
  nodes: readonly TreeNodeDto[],
  nodeId: string,
): readonly PreviewSubquestionSource[] {
  const start = nodes.findIndex((node) => node.id === nodeId);
  if (start < 0) return [];

  const build = (index: number): readonly PreviewSubquestionSource[] =>
    childIndexes(nodes, index).flatMap((child) => {
      const node = nodes[child];
      const question = node?.question;
      if (!node || !question || node.kind !== "QUESTION") return [];

      const nested = build(child);
      return [
        {
          statementLatex: question.statementLatex,
          solutionLatex: question.solutionLatex,
          answerLatex: question.answerLatex,
          complementLatex: question.complementLatex,
          // As alternativas do tipo, como no PDF: a discursiva guarda as de quando era escolha.
          options: visibleOptions(question.type, question.options).map((option) => ({
            statementLatex: option.statementLatex,
            isCorrect: option.isCorrect,
          })),
          originalLabel: node.originalLabel,
          ...(nested.length > 0 ? { subquestions: nested } : {}),
        },
      ];
    });

  return build(start);
}

/**
 * Soltar `activeId` em `overId`, na zona dada, é uma posição que a árvore aceita?
 *
 * É a mesma regra do servidor (`canHaveChild`), perguntada **antes de largar**: a linha fica
 * vermelha em vez de o nó pular de volta com um 409. O servidor continua sendo quem decide; isto é
 * só para a mão não errar.
 */
export function dropIsAllowed(
  nodes: readonly TreeNodeDto[],
  activeId: string,
  overId: string,
  zone: "before" | "after" | "child",
): boolean {
  const active = nodes.find((node) => node.id === activeId);
  const over = nodes.find((node) => node.id === overId);
  if (!active || !over) return true;

  if (zone === "child") return canHaveChild(over.kind, active.kind);

  const parentId = parentIdOf(nodes, overId);
  const parent = nodes.find((node) => node.id === parentId);
  return parent === undefined || canHaveChild(parent.kind, active.kind);
}
