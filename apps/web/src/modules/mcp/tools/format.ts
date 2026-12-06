import { optionLabelAt, QUESTION_TYPES } from "@modules/questions/domain/question-type";

import type {
  OptionView,
  QuestionDetail,
  SubquestionView,
} from "../infrastructure/prisma-question-reader";
import { fenced } from "./tool-kit";

/**
 * Como uma questão aparece para a IA: texto rotulado, com o LaTeX em bloco e o id de tudo o que
 * pode ser editado depois (a questão, a alternativa, a subquestão).
 */

export const QUESTION_TYPE_LABELS: Readonly<Record<string, string>> = {
  DISCURSIVE: "discursiva",
  MULTIPLE_CHOICE: "múltipla escolha (uma correta)",
  MULTIPLE_CORRECT: "múltipla escolha (várias corretas)",
  TRUE_FALSE: "verdadeiro ou falso",
  CESPE: "certo ou errado (CESPE)",
  SUM_OF_CORRECT: "somatório",
  RELATED_ITEMS: "itens relacionados",
};

export const typeLabel = (type: string): string => QUESTION_TYPE_LABELS[type] ?? type;

export const DIFFICULTY_LABELS: Readonly<Record<number, string>> = {
  0: "muito fácil",
  2: "fácil",
  5: "médio",
  7: "difícil",
  10: "muito difícil",
};

function formatOptions(options: readonly OptionView[], indent = ""): string[] {
  if (options.length === 0) return [];
  return options.flatMap((option, index) => [
    `${indent}${optionLabelAt(index)}) ${option.isCorrect ? "(CORRETA) " : ""}[id da alternativa: ${option.id}]`,
    ...fenced(option.statementLatex)
      .split("\n")
      .map((line) => `${indent}${line}`),
  ]);
}

function formatSubquestion(sub: SubquestionView, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const lines = [
    `${pad}### ${sub.label} [id: ${sub.id}] · ${typeLabel(sub.type)}${sub.boundToParent ? " · presa à questão-pai" : ""}${
      sub.tags.length > 0 ? ` · etiquetas: ${sub.tags.join(", ")}` : ""
    }`,
    `${pad}Enunciado:`,
    ...fenced(sub.statementLatex).split("\n").map((line) => `${pad}${line}`),
  ];
  if (sub.options.length > 0) lines.push(`${pad}Alternativas:`, ...formatOptions(sub.options, pad));
  if (sub.answerLatex.trim() !== "") {
    lines.push(`${pad}Resposta:`, ...fenced(sub.answerLatex).split("\n").map((line) => `${pad}${line}`));
  }
  if (sub.solutionLatex.trim() !== "") {
    lines.push(`${pad}Resolução:`, ...fenced(sub.solutionLatex).split("\n").map((line) => `${pad}${line}`));
  }
  for (const child of sub.subquestions) lines.push(...formatSubquestion(child, depth + 1));
  return lines;
}

export function formatQuestion(question: QuestionDetail): string {
  const { location } = question;
  const where = location
    ? [location.workspaceName, location.publicationTitle, ...location.path].join(" › ") +
      (location.originalLabel ? ` · nº ${location.originalLabel}` : "")
    : "(fora da árvore de qualquer livro)";

  const header = [
    `# Questão ${question.id}`,
    `Onde: ${where}${location?.deleted ? " — NA LIXEIRA" : ""}`,
    `Tipo: ${typeLabel(question.type)} · situação ${question.status} · validação ${question.validationStatus}`,
    `Apelido: ${question.nickname ?? "—"}`,
    `Etiquetas: ${question.tags.length > 0 ? question.tags.join(", ") : "—"}`,
    `Dificuldade: ${DIFFICULTY_LABELS[question.difficulty] ?? question.difficulty}` +
      ` · ano ${question.year ?? "—"} · banca ${question.board ?? "—"} · instituição ${question.institution ?? "—"}`,
    ...(location
      ? [`Livro: ${location.publicationId} · biblioteca: ${location.workspaceId}`]
      : []),
  ];

  const body = [
    "",
    "## Enunciado",
    fenced(question.statementLatex),
  ];
  if (question.instructionsLatex.trim() !== "") {
    body.push("", "## Instruções das subquestões", fenced(question.instructionsLatex));
  }
  if (question.options.length > 0) {
    body.push("", "## Alternativas", ...formatOptions(question.options));
  }
  body.push("", "## Resposta", fenced(question.answerLatex));
  body.push("", "## Resolução", fenced(question.solutionLatex));
  if (question.complementLatex.trim() !== "") {
    body.push("", "## Complemento", fenced(question.complementLatex));
  }
  if (question.subquestions.length > 0) {
    body.push("", `## Subquestões (${question.subquestions.length})`);
    for (const sub of question.subquestions) body.push(...formatSubquestion(sub, 0));
  }

  return [...header, ...body].join("\n");
}

/** Os tipos aceitos nos filtros, para o esquema e a mensagem de erro dizerem o mesmo. */
export const TYPES_FOR_FILTER = QUESTION_TYPES;
