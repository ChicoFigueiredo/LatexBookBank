import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { nodeKindLabel } from "@modules/document-tree/domain/node-kind";
import { inferLabelStyle, projectLabel } from "@modules/questions/domain/subquestion-label";

/**
 * A questão inteira, como o servidor MCP a mostra: texto, alternativas, tags, onde ela mora no
 * livro e as subquestões em qualquer profundidade (ADR 0012).
 *
 * É um read model, e mora aqui porque nenhum módulo tinha a leitura de **uma** questão com tudo
 * isso junto — a árvore traz o livro inteiro, e o editor, uma aba por vez. Só lê; toda escrita das
 * ferramentas passa pelos casos de uso dos módulos.
 */

export interface OptionView {
  readonly id: string;
  readonly statementLatex: string;
  readonly isCorrect: boolean;
}

export interface QuestionLocationView {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly publicationId: string;
  readonly publicationTitle: string;
  readonly nodeId: string;
  /** Do capítulo mais alto até o pai imediato da questão. */
  readonly path: readonly string[];
  readonly originalLabel: string | null;
  /** A questão está na lixeira. */
  readonly deleted: boolean;
}

export interface SubquestionView {
  readonly id: string;
  /** `a)`, `II.`: projeção da ordem entre as irmãs. */
  readonly label: string;
  readonly boundToParent: boolean;
  readonly type: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly answerLatex: string;
  readonly options: readonly OptionView[];
  readonly tags: readonly string[];
  readonly subquestions: readonly SubquestionView[];
}

export interface QuestionDetail {
  readonly id: string;
  readonly type: string;
  readonly nickname: string | null;
  readonly status: string;
  readonly validationStatus: string;
  readonly updatedAt: Date;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly answerLatex: string;
  readonly complementLatex: string;
  readonly instructionsLatex: string;
  readonly difficulty: number;
  readonly year: number | null;
  readonly board: string | null;
  readonly institution: string | null;
  readonly role: string | null;
  readonly roleLevel: string | null;
  readonly publisher: string | null;
  readonly videoUrl: string | null;
  readonly options: readonly OptionView[];
  readonly tags: readonly string[];
  readonly location: QuestionLocationView | null;
  readonly subquestions: readonly SubquestionView[];
}

const QUESTION_SELECT = {
  id: true,
  type: true,
  nickname: true,
  status: true,
  validationStatus: true,
  updatedAt: true,
  statementLatex: true,
  solutionLatex: true,
  answerLatex: true,
  complementLatex: true,
  instructionsLatex: true,
  difficulty: true,
  year: true,
  board: true,
  institution: true,
  role: true,
  roleLevel: true,
  publisher: true,
  videoUrl: true,
  boundToParent: true,
  options: {
    orderBy: { sortKey: "asc" },
    select: { id: true, statementLatex: true, isCorrect: true },
  },
  tags: { select: { tag: { select: { name: true } } } },
} as const;

/** Quantos níveis de subquestão se descem: o acervo tem pai, filha e, às vezes, neta. */
const MAX_DEPTH = 6;

export class PrismaQuestionReader {
  async find(questionId: string): Promise<QuestionDetail | null> {
    const row = await prisma.question.findUnique({
      where: { id: questionId },
      select: {
        ...QUESTION_SELECT,
        node: {
          select: {
            id: true,
            parentId: true,
            originalLabel: true,
            deletedAt: true,
            publication: {
              select: { id: true, title: true, workspace: { select: { id: true, name: true } } },
            },
          },
        },
      },
    });
    if (row === null) return null;

    const location =
      row.node === null
        ? null
        : {
            workspaceId: row.node.publication.workspace.id,
            workspaceName: row.node.publication.workspace.name,
            publicationId: row.node.publication.id,
            publicationTitle: row.node.publication.title,
            nodeId: row.node.id,
            path: await this.pathAbove(row.node.parentId),
            originalLabel: row.node.originalLabel,
            deleted: row.node.deletedAt !== null,
          };

    return {
      id: row.id,
      type: row.type,
      nickname: row.nickname,
      status: row.status,
      validationStatus: row.validationStatus,
      updatedAt: row.updatedAt,
      statementLatex: row.statementLatex,
      solutionLatex: row.solutionLatex,
      answerLatex: row.answerLatex,
      complementLatex: row.complementLatex,
      instructionsLatex: row.instructionsLatex ?? "",
      difficulty: row.difficulty,
      year: row.year,
      board: row.board,
      institution: row.institution,
      role: row.role,
      roleLevel: row.roleLevel,
      publisher: row.publisher,
      videoUrl: row.videoUrl,
      options: row.options,
      tags: row.tags.map((link) => link.tag.name),
      location,
      subquestions: row.node === null ? [] : await this.subquestionsOf(row.node.id, 0),
    };
  }

  /** Os títulos dos ancestrais de um nó, do mais alto para o mais baixo. */
  private async pathAbove(parentId: string | null): Promise<readonly string[]> {
    const titles: string[] = [];
    let current = parentId;

    for (let depth = 0; current !== null && depth < 20; depth += 1) {
      const node: {
        title: string | null;
        kind: string;
        originalLabel: string | null;
        parentId: string | null;
      } | null = await prisma.documentNode.findUnique({
        where: { id: current },
        select: { title: true, kind: true, originalLabel: true, parentId: true },
      });
      if (node === null) break;

      const label =
        node.title?.trim() ||
        (node.originalLabel ? `${nodeKindLabel(node.kind)} ${node.originalLabel}` : nodeKindLabel(node.kind));
      // O nó raiz que é o próprio livro não acrescenta nada ao caminho.
      if (node.kind !== "BOOK") titles.unshift(label);
      current = node.parentId;
    }
    return titles;
  }

  private async subquestionsOf(nodeId: string, depth: number): Promise<readonly SubquestionView[]> {
    if (depth >= MAX_DEPTH) return [];

    const children = await prisma.documentNode.findMany({
      where: { parentId: nodeId, kind: "QUESTION", deletedAt: null, questionId: { not: null } },
      orderBy: [{ sortKey: "asc" }, { id: "asc" }],
      select: {
        id: true,
        originalLabel: true,
        question: { select: QUESTION_SELECT },
      },
    });

    const style = inferLabelStyle(children.map((child) => child.originalLabel));
    const views: SubquestionView[] = [];

    for (const [index, child] of children.entries()) {
      const question = child.question;
      if (question === null) continue;

      views.push({
        id: question.id,
        label: projectLabel(index, style),
        boundToParent: question.boundToParent,
        type: question.type,
        statementLatex: question.statementLatex,
        solutionLatex: question.solutionLatex,
        answerLatex: question.answerLatex,
        options: question.options,
        tags: question.tags.map((link) => link.tag.name),
        subquestions: await this.subquestionsOf(child.id, depth + 1),
      });
    }
    return views;
  }

  /** Os ids de todos os nós de um capítulo — ele e a descendência —, para a busca restringir. */
  async nodeIdsUnder(publicationId: string, rootNodeId: string): Promise<readonly string[] | null> {
    const nodes = await prisma.documentNode.findMany({
      where: { publicationId, deletedAt: null },
      select: { id: true, parentId: true },
    });
    if (!nodes.some((node) => node.id === rootNodeId)) return null;

    const childrenOf = new Map<string, string[]>();
    for (const node of nodes) {
      if (node.parentId === null) continue;
      childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node.id]);
    }

    const ids: string[] = [];
    const queue = [rootNodeId];
    while (queue.length > 0) {
      const id = queue.pop() as string;
      ids.push(id);
      queue.push(...(childrenOf.get(id) ?? []));
    }
    return ids;
  }

  /** O livro e a biblioteca da questão, e o nó dela — o que apagar e abrir na lixeira precisam. */
  async locate(
    questionId: string,
  ): Promise<{ readonly publicationId: string; readonly nodeId: string; readonly workspaceId: string } | null> {
    const node = await prisma.documentNode.findFirst({
      where: { questionId, deletedAt: null },
      select: { id: true, publicationId: true, publication: { select: { workspaceId: true } } },
    });
    return node === null
      ? null
      : { publicationId: node.publicationId, nodeId: node.id, workspaceId: node.publication.workspaceId };
  }
}
