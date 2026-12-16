import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { generateKeyBetween } from "@/shared/ordering/fractional-index";

import { publicationsInReachWhere } from "@modules/workspaces/infrastructure/library-reach-where";
import { loadLibraryReach } from "@modules/workspaces/infrastructure/prisma-library-reach";

import { candidatesWhere } from "./prisma-candidate-where";
import { assessmentContentOf, subquestionOptionsOf } from "@modules/assessments/domain/question-content";
import type { AssessmentQuestionContent } from "@modules/assessments/domain/assessment-template";
import type { Variant } from "@modules/assessments/domain/variant";
import type { AssessmentRecord } from "@modules/assessments/application/compose-assessment";
import type {
  AssessmentItemOrdering,
  AssessmentStore,
} from "@modules/assessments/application/manage-assessments";
import type { StoredVariant } from "@modules/assessments/application/describe-assessment";
import type { QuestionStanding } from "@modules/assessments/domain/admission";
import type {
  SubquestionContent,
  SubquestionException,
} from "@modules/assessments/domain/subquestion-plan";

/**
 * Persistência de avaliações.
 *
 * A questão entra por **referência**, nunca por cópia (schema §20): a mesma questão aparece em
 * provas diferentes sem duplicação, e corrigir o enunciado corrige em todas. Congelar o texto na
 * prova seria o caminho para um acervo com trinta versões da mesma questão, todas ligeiramente
 * diferentes.
 *
 * O `pinnedLastOptionIds` é `String` com JSON dentro porque o conector SQLite não tem `Json`
 * (D24). A conversão acontece aqui, na fronteira, e o domínio nunca vê a string.
 *
 * Ver spec §20 · D24 · issue #143.
 */

export interface AssessmentSummary {
  readonly id: string;
  readonly title: string;
  readonly questionCount: number;
  readonly variantLabels: readonly string[];
}

export async function listAssessments(workspaceId: string): Promise<readonly AssessmentSummary[]> {
  const rows = await prisma.assessment.findMany({
    where: { workspaceId },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      sections: { select: { _count: { select: { items: true } } } },
      variants: { select: { label: true }, orderBy: { label: "asc" } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    questionCount: row.sections.reduce((total, section) => total + section._count.items, 0),
    variantLabels: row.variants.map((variant) => variant.label),
  }));
}

export async function createAssessment(input: {
  workspaceId: string;
  title: string;
  subtitle: string | null;
  notes: string | null;
}): Promise<{ id: string }> {
  return prisma.assessment.create({
    data: {
      workspaceId: input.workspaceId,
      title: input.title,
      subtitle: input.subtitle,
      notes: input.notes,
      // Uma seção nasce junto: seção é agrupamento ("Parte I"), e exigir que a pessoa crie uma
      // antes de poder acrescentar a primeira questão seria cerimônia por uma prova que quase
      // sempre tem uma parte só.
      sections: { create: { sortKey: "a0" } },
    },
    select: { id: true },
  });
}

export async function findAssessment(assessmentId: string): Promise<AssessmentRecord | null> {
  const row = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      id: true,
      title: true,
      subtitle: true,
      notes: true,
      sections: {
        orderBy: { sortKey: "asc" },
        select: {
          items: {
            orderBy: { sortKey: "asc" },
            select: {
              questionId: true,
              points: true,
              pinnedLastOptionIdsJson: true,
              subquestions: { select: { subquestionId: true, included: true, points: true } },
            },
          },
        },
      },
    },
  });

  if (row === null) return null;

  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    notes: row.notes,
    items: row.sections.flatMap((section) =>
      section.items.map((item) => ({
        questionId: item.questionId,
        points: item.points,
        pinnedLastOptionIds: parseIds(item.pinnedLastOptionIdsJson),
        // Só quando há exceção: o item comum segue com a forma de sempre.
        ...(item.subquestions.length > 0 ? { subquestions: item.subquestions } : {}),
      })),
    ),
  };
}

/** JSON malformado vira lista vazia: uma prova não deve deixar de sair por causa disso. */
function parseIds(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * A questão vista da prova: aparece nesta biblioteca (ADR 0024), e está na lixeira? `null` quando a prova não existe.
 *
 * A decisão é do domínio (`admissionRefusal`); aqui só os fatos — e na **mesma** consulta, porque
 * duas idas ao banco poderiam ler estados diferentes.
 */
export async function standingOf(
  assessmentId: string,
  questionId: string,
): Promise<QuestionStanding | null> {
  const prova = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { workspaceId: true },
  });
  if (prova === null) return null;

  // O acervo da prova é o alcance da biblioteca dela (ADR 0024): os livros dela, os compartilhados
  // com ela e os das incluídas. O alcance é sobre bibliotecas e muda pouco; o estado do nó, que é
  // o que muda, continua vindo numa consulta só.
  const alcance = publicationsInReachWhere((await loadLibraryReach(prova.workspaceId)).libraryIds);

  const publication = await prisma.publication.findFirst({
    where: { AND: [alcance, { nodes: { some: { questionId } } }] },
    // O nó vem junto para a conferência da lixeira: é da biblioteca, mas pode estar excluído (#263).
    select: {
      id: true,
      // O pai do nó diz se é subquestão: a prova leva a questão-pai, não a filha avulsa.
      nodes: {
        where: { questionId },
        select: { deletedAt: true, parent: { select: { kind: true } } },
      },
    },
  });

  if (publication === null) return { kind: "foreign" };
  return {
    kind: "own",
    inTrash: publication.nodes.some((node) => node.deletedAt !== null),
    isSubquestion: publication.nodes.some((node) => node.parent?.kind === "QUESTION"),
  };
}

/** Põe a questão no fim da primeira seção. */
export async function appendItem(
  assessmentId: string,
  questionId: string,
): Promise<"added" | "already" | "no_section"> {
  const section = await prisma.assessmentSection.findFirst({
    where: { assessmentId },
    orderBy: { sortKey: "asc" },
    select: {
      id: true,
      items: { orderBy: { sortKey: "desc" }, take: 1, select: { sortKey: true } },
    },
  });
  if (section === null) return "no_section";

  // A mesma questão duas vezes na mesma prova é engano, e o schema já recusa pelo par único —
  // mas devolver "não acrescentei" é melhor que estourar uma constraint por um clique repetido.
  const existing = await prisma.assessmentItem.findUnique({
    where: { sectionId_questionId: { sectionId: section.id, questionId } },
    select: { id: true },
  });
  if (existing !== null) return "already";

  await prisma.assessmentItem.create({
    data: {
      sectionId: section.id,
      questionId,
      // Fractional index, como na árvore: acrescentar no fim não reescreve a prova inteira.
      sortKey: generateKeyBetween(section.items[0]?.sortKey ?? null, null),
    },
  });

  return "added";
}

/**
 * Põe o item na posição `toIndex` da sua seção. Só a chave do item muda — fractional index entre os
 * vizinhos que ficam —, e a prova não é reescrita.
 */
export async function moveItem(
  assessmentId: string,
  questionId: string,
  toIndex: number,
): Promise<number | null> {
  const item = await prisma.assessmentItem.findFirst({
    where: { questionId, section: { assessmentId } },
    select: { id: true, sectionId: true },
  });
  if (item === null) return null;

  const others = await prisma.assessmentItem.findMany({
    where: { sectionId: item.sectionId, NOT: { id: item.id } },
    orderBy: { sortKey: "asc" },
    select: { sortKey: true },
  });

  const index = Math.max(0, Math.min(Math.trunc(toIndex), others.length));
  await prisma.assessmentItem.update({
    where: { id: item.id },
    data: {
      sortKey: generateKeyBetween(others[index - 1]?.sortKey ?? null, others[index]?.sortKey ?? null),
    },
  });
  return index;
}

export async function removeItem(assessmentId: string, questionId: string): Promise<void> {
  await prisma.assessmentItem.deleteMany({
    where: { questionId, section: { assessmentId } },
  });
}

/**
 * Apaga a avaliação inteira: seções, itens, variantes e mapas de letra vão junto por cascade.
 *
 * Sem trava aqui: avisar antes de destruir o gabarito das variantes é regra, e mora no caso de uso
 * (`deleteAssessment` em `manage-assessments`). A questão em si nunca é tocada: `AssessmentItem`
 * referencia, nunca copia (D9/§18).
 */
export async function deleteAssessmentRow(assessmentId: string): Promise<void> {
  await prisma.assessment.deleteMany({ where: { id: assessmentId } });
}

/** As variantes já sorteadas, para quem precisa avisar antes de destruir o gabarito delas. */
export async function variantLabelsOf(assessmentId: string): Promise<readonly string[] | null> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { variants: { select: { label: true }, orderBy: { label: "asc" } } },
  });

  return assessment === null ? null : assessment.variants.map((variant) => variant.label);
}

/**
 * Guarda a variante **com o mapa de letras**.
 *
 * Numa transação: meia variante gravada daria uma prova cujo gabarito cobre parte das questões, e
 * é exatamente na parte faltante que a correção erraria sem avisar.
 *
 * Regravar a mesma label apaga a anterior. É deliberado: sortear de novo com a mesma letra é o
 * gesto de "esta prova ainda não foi impressa"; manter as duas deixaria dois gabaritos válidos
 * para o mesmo nome, e ninguém saberia qual foi para a sala.
 */
export async function saveVariant(
  assessmentId: string,
  variant: Variant,
  spec: {
    shuffleQuestions: boolean;
    shuffleOptions: boolean;
    /** Padrão: não. */
    shuffleSubquestions?: boolean;
  },
): Promise<{ id: string }> {
  return prisma.$transaction(async (tx) => {
    await tx.assessmentVariant.deleteMany({ where: { assessmentId, label: variant.label } });

    const created = await tx.assessmentVariant.create({
      data: {
        assessmentId,
        label: variant.label,
        seed: variant.seed,
        shuffleQuestions: spec.shuffleQuestions,
        shuffleOptions: spec.shuffleOptions,
        shuffleSubquestions: spec.shuffleSubquestions ?? false,
      },
      select: { id: true },
    });

    for (const [index, question] of variant.questions.entries()) {
      const variantQuestion = await tx.assessmentVariantQuestion.create({
        data: { variantId: created.id, questionId: question.questionId, position: index + 1 },
        select: { id: true },
      });

      await tx.assessmentVariantOptionMap.createMany({
        data: question.optionIds.map((optionId, position) => ({
          variantQuestionId: variantQuestion.id,
          optionId,
          displayedLabel: question.labelByOptionId[optionId] ?? "",
          position: position + 1,
        })),
      });

      // As alternativas das subquestões de múltipla escolha, no mesmo mapa das da questão: o id
      // da alternativa é único, e a letra impressa é a posição dela na ordem da subquestão.
      for (const order of Object.values(question.subquestionOptions)) {
        const position = new Map(order.optionIds.map((id, index) => [id, index + 1]));
        await tx.assessmentVariantOptionMap.createMany({
          data: order.optionIds.map((optionId) => ({
            variantQuestionId: variantQuestion.id,
            optionId,
            displayedLabel: order.labelByOptionId[optionId] ?? "",
            position: position.get(optionId) ?? 0,
          })),
        });
      }

      // A ordem impressa das subquestões, com o rótulo que saiu: como o mapa de alternativas, é
      // o gabarito de uma prova que pode já ter ido para a sala — a seed só a reproduz enquanto
      // a questão tiver as mesmas subquestões.
      if (question.subquestions.length > 0) {
        await tx.assessmentVariantSubquestionMap.createMany({
          data: question.subquestions.map((entry) => ({
            variantQuestionId: variantQuestion.id,
            parentQuestionId: entry.parentQuestionId,
            subquestionId: entry.subquestionId,
            displayedLabel: entry.displayedLabel,
            position: entry.position,
          })),
        });
      }
    }

    return created;
  });
}

/** As variantes gravadas com a ordem impressa das subquestões — para a tela, só leitura. */
export async function storedVariantsOf(
  assessmentId: string,
): Promise<readonly StoredVariant[]> {
  const rows = await prisma.assessmentVariant.findMany({
    where: { assessmentId },
    orderBy: { label: "asc" },
    select: {
      label: true,
      seed: true,
      shuffleSubquestions: true,
      questions: {
        orderBy: { position: "asc" },
        select: {
          questionId: true,
          position: true,
          subquestions: {
            select: {
              parentQuestionId: true,
              subquestionId: true,
              displayedLabel: true,
              position: true,
            },
          },
        },
      },
    },
  });
  return rows;
}

/**
 * Grava o que o item diz de si: os pontos e as exceções das subquestões.
 *
 * As exceções são **substituídas** (apaga e regrava) numa transação: o conjunto que a tela mostra é
 * o conjunto que fica. Só a exceção tem linha — a regra de quem não pode sair é do caso de uso.
 */
export async function saveItemSettings(
  assessmentId: string,
  questionId: string,
  settings: { points?: number | null; subquestions?: readonly SubquestionException[] },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const item = await tx.assessmentItem.findFirst({
      where: { questionId, section: { assessmentId } },
      select: { id: true },
    });
    if (item === null) return false;

    if (settings.points !== undefined) {
      await tx.assessmentItem.update({ where: { id: item.id }, data: { points: settings.points } });
    }

    if (settings.subquestions !== undefined) {
      await tx.assessmentItemSubquestion.deleteMany({ where: { itemId: item.id } });
      if (settings.subquestions.length > 0) {
        await tx.assessmentItemSubquestion.createMany({
          data: settings.subquestions.map((entry) => ({
            itemId: item.id,
            subquestionId: entry.subquestionId,
            included: entry.included,
            points: entry.points,
          })),
        });
      }
    }
    return true;
  });
}

/** O conteúdo das questões da prova, na forma que o template espera. */
export async function contentFor(
  questionIds: readonly string[],
): Promise<Record<string, AssessmentQuestionContent>> {
  const rows = await prisma.question.findMany({
    where: { id: { in: [...questionIds] } },
    select: {
      id: true,
      type: true,
      statementLatex: true,
      solutionLatex: true,
      answerLatex: true,
      instructionsLatex: true,
      shuffleSubquestions: true,
      options: {
        orderBy: { sortKey: "asc" },
        select: { id: true, statementLatex: true, isCorrect: true },
      },
      node: { select: { id: true, deletedAt: true } },
    },
  });

  const subquestions = await loadSubquestions(
    rows.flatMap((row) => (row.node === null ? [] : [row.node.id])),
  );

  return Object.fromEntries(
    rows.map((row) => [
      row.id,
      // O tipo decide o que se imprime, e quem responde é o plugin dele (#262).
      // Excluir um capítulo marca a subárvore inteira, então o nó da própria questão basta (#263).
      assessmentContentOf(row, {
        inTrash: row.node?.deletedAt != null,
        subquestions: row.node === null ? [] : (subquestions.get(row.node.id) ?? []),
      }),
    ]),
  );
}

/**
 * As subquestões vivas de cada nó, em ordem de nó e em qualquer profundidade (ADR 0012).
 *
 * Uma consulta por nível, para todos os pais de uma vez: a profundidade de uma questão é a de um
 * livro de exercícios (pai, filha, às vezes neta), e a prova pode ter dezenas de itens. O nó
 * excluído leva a subárvore junto — fica de fora, como na compilação. `seen` impede o laço se um
 * ciclo chegar gravado.
 */
async function loadSubquestions(
  rootNodeIds: readonly string[],
): Promise<Map<string, readonly SubquestionContent[]>> {
  const seen = new Set<string>(rootNodeIds);
  const childrenByNode = new Map<string, SubquestionContent[]>();
  const contentByNode = new Map<
    string,
    SubquestionContent & { subquestions: SubquestionContent[] }
  >();

  let level = [...rootNodeIds];
  while (level.length > 0) {
    const rows = await prisma.documentNode.findMany({
      where: {
        parentId: { in: level },
        kind: "QUESTION",
        deletedAt: null,
        questionId: { not: null },
      },
      orderBy: [{ sortKey: "asc" }, { id: "asc" }],
      select: {
        id: true,
        parentId: true,
        originalLabel: true,
        question: {
          select: {
            id: true,
            statementLatex: true,
            solutionLatex: true,
            answerLatex: true,
            type: true,
            instructionsLatex: true,
            shuffleSubquestions: true,
            boundToParent: true,
            options: {
              orderBy: [{ sortKey: "asc" }, { id: "asc" }],
              select: { id: true, statementLatex: true, isCorrect: true },
            },
          },
        },
      },
    });

    level = [];
    for (const row of rows) {
      if (row.question === null || row.parentId === null || seen.has(row.id)) continue;
      seen.add(row.id);

      const content = {
        id: row.question.id,
        originalLabel: row.originalLabel,
        boundToParent: row.question.boundToParent,
        shuffleSubquestions: row.question.shuffleSubquestions,
        instructionsLatex: row.question.instructionsLatex ?? "",
        statementLatex: row.question.statementLatex,
        solutionLatex: row.question.solutionLatex,
        answerLatex: row.question.answerLatex,
        ...subquestionOptionsOf(row.question),
        subquestions: [] as SubquestionContent[],
      };
      contentByNode.set(row.id, content);

      // Os filhos entram no pai pela referência: o pai (nó) já foi lido num nível anterior, ou é
      // a raiz, e a lista dele é a mesma que se devolve.
      const parentContent = contentByNode.get(row.parentId);
      const siblings = parentContent?.subquestions ?? childrenByNode.get(row.parentId) ?? [];
      siblings.push(content);
      if (parentContent === undefined) childrenByNode.set(row.parentId, siblings);
      level.push(row.id);
    }
  }

  return childrenByNode;
}

/**
 * Questões que podem entrar na prova.
 *
 * Do mesmo workspace da avaliação, com o resumo pronto. O limite existe porque o acervo tem
 * milhares: uma lista sem teto travaria a tela justamente na biblioteca grande, que é onde
 * montar prova importa mais. A busca por texto é da Fase 11 e entra aqui quando a tela crescer.
 */
export async function listCandidateQuestions(
  assessmentId: string,
  limit = 200,
): Promise<readonly { id: string; title: string }[]> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { workspaceId: true },
  });
  if (assessment === null) return [];

  const rows = await prisma.question.findMany({
    where: candidatesWhere((await loadLibraryReach(assessment.workspaceId)).libraryIds, assessmentId),
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: { id: true, nickname: true, statementLatex: true },
  });

  return rows.map((row) => ({
    id: row.id,
    title: row.nickname ?? row.statementLatex.slice(0, 80) ?? row.id,
  }));
}

/** O acervo das avaliações, na forma que os casos de uso de `manage-assessments` pedem. */
export class PrismaAssessmentStore implements AssessmentStore, AssessmentItemOrdering {
  create = createAssessment;
  find = findAssessment;
  standingOf = standingOf;
  appendItem = appendItem;
  removeItem = removeItem;
  variantLabelsOf = variantLabelsOf;
  delete = deleteAssessmentRow;
  contentFor = contentFor;
  saveVariant = saveVariant;
  saveItemSettings = saveItemSettings;
  moveItem = moveItem;
}
