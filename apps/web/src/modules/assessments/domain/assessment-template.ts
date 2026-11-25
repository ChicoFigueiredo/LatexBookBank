import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { optionLabelAt } from "@modules/questions/domain/question-type";
import { cutAtSubquestionsMark } from "@modules/questions/domain/subquestion-position";

import type { SubquestionContent, SubquestionOrderEntry } from "./subquestion-plan";
import type { SubquestionOptionOrder, Variant, VariantQuestion } from "./variant";

/**
 * As três versões de uma prova, **do mesmo sorteio**.
 *
 * É a razão de o template ser separado da variante. Se cada versão embaralhasse por conta
 * própria, o gabarito do professor não corresponderia à prova do aluno — e ninguém perceberia até
 * a correção, quando já não há o que fazer.
 *
 * Aqui o template decide **apresentação** (o que aparece, com que cabeçalho) e a variante decide
 * **conteúdo** (qual questão, em que ordem, com que letra). As três leem a mesma variante.
 *
 * Ver spec §20 · issue #129.
 */

export const TEMPLATE_AUDIENCES = ["STUDENT", "TEACHER", "ANSWER_KEY"] as const;
export type TemplateAudience = (typeof TEMPLATE_AUDIENCES)[number];

export interface AssessmentQuestionContent {
  readonly questionId: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  /**
   * A resposta final (CONTEXT.md, *Resposta*). É o que o gabarito mostra para a questão sem
   * alternativas; na objetiva quem responde são as letras, e ela não entra.
   */
  readonly answerLatex: string;
  /**
   * As alternativas **que o tipo mostra**, por id.
   *
   * Vazio para tipo sem alternativas, mesmo que o banco guarde algumas: a discursiva que já foi
   * escolha simples não imprime a)…e) (#262).
   */
  readonly options: Readonly<Record<string, string>>;
  /** As corretas, por `optionId` — **todas**: a múltipla escolha tem várias (#262). */
  readonly correctOptionIds: readonly string[];
  /** O tipo tem alternativas — e portanto um gabarito por letra. */
  readonly hasOptions: boolean;
  /** O tipo tem plugin. Sem plugin, a avaliação não sabe imprimir nem corrigir a questão. */
  readonly supported: boolean;
  readonly points: number | null;
  /**
   * O nó da questão está na lixeira (#263).
   *
   * A prova referencia a questão, e excluí-la da árvore não a tira da prova. Sem este campo, a
   * variante seguinte a imprimia — no gabarito e na versão do professor — enquanto a pessoa a
   * achava excluída.
   */
  readonly inTrash: boolean;
  /**
   * As subquestões da questão (ADR 0012), na ordem do livro e em qualquer profundidade. Ausente
   * ou vazio: a questão não tem. O que entra e em que ordem sai da variante, não daqui.
   */
  readonly subquestions?: readonly SubquestionContent[];
  /** O pai deixa as filhas livres trocarem de ordem numa variante que pedir. */
  readonly shuffleSubquestions?: boolean;
  /** Para quem monta a prova. **Não vai para o PDF**: aparece na tela de montagem. */
  readonly instructionsLatex?: string;
  /**
   * Pontos de cada subquestão que entra, por id (`allocatePoints`). Ausente: a prova não mostra
   * pontos por subquestão.
   */
  readonly subquestionPoints?: Readonly<Record<string, number | null>>;
}

export interface AssessmentHeader {
  readonly title: string;
  readonly subtitle: string | null;
  readonly notes: string | null;
  readonly variantLabel: string;
}

export interface TemplateOptions {
  /** Espaço em branco depois de cada questão discursiva, em centímetros. */
  readonly answerSpaceCm?: number;
  readonly showPoints?: boolean;
  readonly preambleLatex?: string;
}

const DEFAULT_PREAMBLE = [
  "\\documentclass[11pt,a4paper]{article}",
  "\\usepackage[T1]{fontenc}",
  "\\usepackage[utf8]{inputenc}",
  "\\usepackage[brazil]{babel}",
  "\\usepackage[margin=2.2cm]{geometry}",
  "\\usepackage{amsmath,amssymb}",
  "\\usepackage{enumitem}",
  "\\usepackage{siunitx}",
  // O acervo usa `\real` como unidade monetária, e sem esta linha metade das questões não
  // compila — descoberto compilando questão de verdade, na Fase 6.
  "\\DeclareSIUnit{\\real}{R\\$}",
  "\\pagestyle{plain}",
].join("\n");

/**
 * Monta o LaTeX de uma versão.
 *
 * A `variant` é a mesma nas três chamadas — é o que garante que a letra impressa na prova do
 * aluno é a letra que o gabarito do professor cita.
 */
export function renderAssessment(input: {
  readonly audience: TemplateAudience;
  readonly header: AssessmentHeader;
  readonly variant: Variant;
  readonly content: Readonly<Record<string, AssessmentQuestionContent>>;
  readonly options?: TemplateOptions;
}): string {
  const options = input.options ?? {};
  const preamble = options.preambleLatex ?? DEFAULT_PREAMBLE;

  const body =
    input.audience === "ANSWER_KEY"
      ? answerKeyBody(input.variant, input.content)
      : questionsBody(input.audience, input.variant, input.content, options);

  return [
    preamble,
    "",
    "\\begin{document}",
    "",
    ...headerLines(input.header, input.audience),
    "",
    body,
    "",
    "\\end{document}",
    "",
  ].join("\n");
}

/**
 * O cabeçalho, **escapado**: título, subtítulo e instruções são texto do usuário, e um `&` ou uma
 * barra invertida num título quebraria a compilação. O enunciado não passa por aqui — ele já é
 * LaTeX, e escapá-lo transformaria `\frac{1}{2}` em texto literal.
 */
function headerLines(header: AssessmentHeader, audience: TemplateAudience): string[] {
  const suffix =
    audience === "TEACHER"
      ? " \\hfill \\textbf{[PROFESSOR]}"
      : audience === "ANSWER_KEY"
        ? " \\hfill \\textbf{[GABARITO]}"
        : "";

  return [
    "\\begin{center}",
    `  {\\Large \\textbf{${escapeLatexText(header.title)}}}${suffix}\\\\[2pt]`,
    ...(header.subtitle ? [`  {\\large ${escapeLatexText(header.subtitle)}}\\\\[2pt]`] : []),
    // "Variante", e não "Versão": é o termo do glossário, e "versão" aqui já quer dizer outra
    // coisa — as três saídas (aluno, professor, gabarito) da mesma variante.
    `  {\\small Variante ${escapeLatexText(header.variantLabel)}}`,
    "\\end{center}",
    ...(header.notes && audience !== "ANSWER_KEY"
      ? ["", "\\noindent", escapeLatexText(header.notes), ""]
      : []),
    // Linha para nome e turma só na versão do aluno: é ele quem preenche.
    ...(audience === "STUDENT"
      ? ["", "\\noindent Nome: \\hrulefill\\ Turma: \\rule{3cm}{0.4pt}", "", "\\vspace{4pt}\\hrule"]
      : ["", "\\hrule"]),
  ];
}

function questionsBody(
  audience: TemplateAudience,
  variant: Variant,
  content: Readonly<Record<string, AssessmentQuestionContent>>,
  options: TemplateOptions,
): string {
  const parts: string[] = ["\\begin{enumerate}[leftmargin=*, itemsep=10pt]"];

  for (const question of variant.questions) {
    const item = content[question.questionId];
    // Questão sem conteúdo é dado incoerente. Pular em silêncio produziria uma prova com uma
    // questão a menos e numeração que não bate com o gabarito.
    if (item === undefined) {
      throw new Error(`Sem conteúdo para a questão \`${question.questionId}\`.`);
    }

    const points =
      options.showPoints === true && item.points !== null
        ? ` \\hfill {\\small (${formatPoints(item.points)} pt)}`
        : "";

    const subquestions = subquestionTree(item, question);
    // A lista das subquestões entra no lugar da marca `% [subquestoes]` do enunciado, quando há: o
    // que vem depois dela (o fechamento) sai depois da lista e antes das alternativas. Sem marca, ou
    // sem subquestões na prova, o enunciado sai inteiro de uma vez, como sempre.
    const cut = subquestions.length > 0 ? cutAtSubquestionsMark(item.statementLatex) : null;

    parts.push(`  \\item ${cut ? cut.opening.trimEnd() : item.statementLatex}${points}`);

    if (subquestions.length > 0) {
      // Logo depois do enunciado do pai (ou da abertura) e **antes** das alternativas, que na
      // múltipla escolha continuam no pai e citam as presas pelo numeral (ADR 0012).
      parts.push(
        ...subquestionList({
          nodes: subquestions,
          audience,
          item,
          options,
          indent: "  ",
        }),
      );
      if (cut !== null && cut.closing.trim() !== "") parts.push("", `  ${cut.closing.trim()}`);
    }

    if (question.optionIds.length > 0) {
      parts.push("  \\begin{enumerate}[label=\\alph*), itemsep=2pt, topsep=4pt]");

      for (const optionId of question.optionIds) {
        const text = item.options[optionId] ?? "";
        // Na versão do professor a correta vem marcada **no lugar dela**, não numa lista à parte:
        // corrigir olhando a prova é o gesto real, e uma lista no fim obrigaria a ir e voltar.
        // **Todas** as corretas: marcar só a primeira penaliza quem acertou a segunda (#262).
        const mark =
          audience === "TEACHER" && item.correctOptionIds.includes(optionId)
            ? "\\textbf{[X]} "
            : "";
        parts.push(`    \\item ${mark}${text}`);
      }

      parts.push("  \\end{enumerate}");
    } else if (
      subquestions.length === 0 &&
      audience === "STUDENT" &&
      (options.answerSpaceCm ?? 0) > 0
    ) {
      // Espaço para responder, só na prova do aluno: na do professor ele empurraria a resolução
      // para longe do enunciado.
      parts.push(`  \\vspace{${(options.answerSpaceCm ?? 0).toFixed(1)}cm}`);
    }

    if (audience === "TEACHER" && item.solutionLatex.trim() !== "") {
      parts.push("", `  \\textbf{Resolução.} ${item.solutionLatex}`, "");
    }

    if (audience === "TEACHER") parts.push(...subquestionSolutions(subquestions, []));
  }

  parts.push("\\end{enumerate}");
  return parts.join("\n");
}

/**
 * O gabarito, em tabela.
 *
 * Sai do **mapa da variante**, não de um novo sorteio — é a diferença entre conferir contra o que
 * foi impresso e torcer para dar o mesmo.
 *
 * A questão sem alternativas responde com a resposta dela, quando há uma (CONTEXT.md, *Resposta*);
 * sem resposta, o traço de sempre.
 */
function answerKeyBody(
  variant: Variant,
  content: Readonly<Record<string, AssessmentQuestionContent>>,
): string {
  const rows: string[] = [];
  let anyAnswer = false;

  for (const [index, question] of variant.questions.entries()) {
    const item = content[question.questionId];
    if (item === undefined) {
      throw new Error(`Sem conteúdo para a questão \`${question.questionId}\`.`);
    }

    // As letras na ordem em que foram impressas; uma correta fora da variante é dado incoerente,
    // e sai como `?` para aparecer na conferência em vez de sumir.
    const letters = [...item.correctOptionIds]
      .sort((a, b) => positionIn(question.optionIds, a) - positionIn(question.optionIds, b))
      .map((optionId) => question.labelByOptionId[optionId] ?? "?");

    const answer = item.hasOptions ? "" : item.answerLatex.trim();
    if (answer !== "") anyAnswer = true;

    const cell = answer !== "" ? answer : letters.length === 0 ? "---" : letters.join(", ");
    const children = subquestionTree(item, question);
    // O pai discursivo que só tem as filhas a responder não ganha uma linha de traço sozinha.
    if (children.length === 0 || cell !== "---") rows.push(`${index + 1} & ${cell} \\\\`);

    for (const row of subquestionAnswerRows(children, [], item.hasOptions)) {
      if (row.answer !== "") anyAnswer = true;
      // O rótulo exibido na prova, e não o do livro: é o que a pessoa vê ao corrigir.
      rows.push(
        `${index + 1}~${row.path.join(" ")} & ${row.answer === "" ? "---" : row.answer} \\\\`,
      );
    }
  }

  return [
    "\\begin{center}",
    // A resposta é texto corrido: numa coluna `c` ela não quebra linha e sai pela margem, e um
    // parágrafo dentro dela nem compila. Só quando há uma — o gabarito só de letras fica como era.
    anyAnswer ? "\\begin{tabular}{|c|p{0.75\\linewidth}|}" : "\\begin{tabular}{|c|c|}",
    "\\hline",
    "\\textbf{Questão} & \\textbf{Resposta} \\\\",
    "\\hline",
    ...rows,
    "\\hline",
    "\\end{tabular}",
    "\\end{center}",
  ].join("\n");
}

/** Posição da alternativa na variante; a que não está nela vai para o fim. */
const positionIn = (optionIds: readonly string[], optionId: string): number => {
  const index = optionIds.indexOf(optionId);
  return index < 0 ? optionIds.length : index;
};

const formatPoints = (points: number): string =>
  Number.isInteger(points) ? String(points) : points.toFixed(1).replace(".", ",");

// ---------------------------------------------------------------------------------------------
// Subquestões (ADR 0012)
// ---------------------------------------------------------------------------------------------

/** A subquestão como saiu impressa: o conteúdo, o rótulo exibido e as filhas, na ordem da prova. */
interface PrintedSubquestion {
  readonly content: SubquestionContent;
  readonly label: string;
  /** As alternativas próprias, na ordem e com as letras da variante; ausente: não tem. */
  readonly options?: SubquestionOptionOrder;
  readonly children: readonly PrintedSubquestion[];
}

/**
 * A árvore impressa de um item, montada **da variante** (a ordem e o rótulo) e do conteúdo (o
 * texto). O que não está na variante não sai: a subquestão que ficou de fora da prova não tem
 * entrada no mapa.
 */
function subquestionTree(
  item: AssessmentQuestionContent,
  question: VariantQuestion,
): readonly PrintedSubquestion[] {
  const entries: readonly SubquestionOrderEntry[] = question.subquestions;
  if (entries.length === 0) return [];

  const contentById = new Map<string, SubquestionContent>();
  const collect = (nodes: readonly SubquestionContent[]): void => {
    for (const node of nodes) {
      contentById.set(node.id, node);
      collect(node.subquestions);
    }
  };
  collect(item.subquestions ?? []);

  const childrenOf = (parentId: string): readonly PrintedSubquestion[] =>
    entries
      .filter((entry) => entry.parentQuestionId === parentId)
      .sort((a, b) => a.position - b.position)
      .map((entry) => {
        const content = contentById.get(entry.subquestionId);
        // Dado incoerente, como a questão sem conteúdo: pular daria uma prova diferente do mapa.
        if (content === undefined) {
          throw new Error(`Sem conteúdo para a subquestão \`${entry.subquestionId}\`.`);
        }
        const options = question.subquestionOptions[entry.subquestionId];
        return {
          content,
          label: entry.displayedLabel,
          ...(options === undefined ? {} : { options }),
          children: childrenOf(entry.subquestionId),
        };
      });

  return childrenOf(item.questionId);
}

/** Pontos de subquestão: até duas casas, sem zeros à direita (`3,33`, `2,5`, `1`). */
const formatSubquestionPoints = (points: number): string =>
  String(Math.round(points * 100) / 100).replace(".", ",");

/** A lista das filhas: `\item[{a)}]` com o rótulo exibido, e a lista delas dentro do `\item`. */
function subquestionList(input: {
  readonly nodes: readonly PrintedSubquestion[];
  readonly audience: TemplateAudience;
  readonly item: AssessmentQuestionContent;
  readonly options: TemplateOptions;
  readonly indent: string;
}): string[] {
  const { nodes, audience, item, options, indent } = input;
  const lines: string[] = [`${indent}\\begin{enumerate}[itemsep=2pt, topsep=4pt]`];

  for (const node of nodes) {
    const points = item.subquestionPoints?.[node.content.id];
    const shown =
      options.showPoints === true && points !== undefined && points !== null
        ? ` \\hfill {\\small (${formatSubquestionPoints(points)} pt)}`
        : "";

    // O rótulo entre chaves: `\item[a)]` fecha no primeiro `]`, e o estilo do livro pode ter um (`[a]`).
    lines.push(`${indent}  \\item[{${node.label}}] ${node.content.statementLatex}${shown}`);

    if (node.options !== undefined) {
      lines.push(`${indent}    \\begin{enumerate}[label=\\alph*), itemsep=2pt, topsep=4pt]`);
      for (const optionId of node.options.optionIds) {
        const mark =
          audience === "TEACHER" && node.content.correctOptionIds?.includes(optionId) === true
            ? "\\textbf{[X]} "
            : "";
        lines.push(`${indent}      \\item ${mark}${node.content.options?.[optionId] ?? ""}`);
      }
      lines.push(`${indent}    \\end{enumerate}`);
    }

    if (node.children.length > 0) {
      lines.push(...subquestionList({ ...input, nodes: node.children, indent: `${indent}    ` }));
    } else if (node.options === undefined && audience === "STUDENT" && (options.answerSpaceCm ?? 0) > 0) {
      lines.push(`${indent}    \\vspace{${(options.answerSpaceCm ?? 0).toFixed(1)}cm}`);
    }
  }

  lines.push(`${indent}\\end{enumerate}`);
  return lines;
}

/** A resolução de cada subquestão, sob o rótulo dela; o caminho (`II. a)`) junta os níveis. */
function subquestionSolutions(
  nodes: readonly PrintedSubquestion[],
  path: readonly string[],
): string[] {
  return nodes.flatMap((node) => {
    const here = [...path, node.label];
    const own =
      node.content.solutionLatex.trim() === ""
        ? []
        : ["", `  \\textbf{Resolução ${here.join(" ")}} ${node.content.solutionLatex}`, ""];
    return [...own, ...subquestionSolutions(node.children, here)];
  });
}

/**
 * As linhas do gabarito das subquestões, em ordem impressa. Questão de alternativas só mostra as
 * que têm resposta: as afirmações presas ("I.", "II.") não têm, e uma coluna de traços seria ruído.
 */
function subquestionAnswerRows(
  nodes: readonly PrintedSubquestion[],
  path: readonly string[],
  parentHasOptions: boolean,
): { readonly path: readonly string[]; readonly answer: string }[] {
  return nodes.flatMap((node) => {
    const here = [...path, node.label];
    const letters =
      node.options === undefined
        ? []
        : [...(node.content.correctOptionIds ?? [])]
            .sort(
              (a, b) =>
                positionIn(node.options?.optionIds ?? [], a) -
                positionIn(node.options?.optionIds ?? [], b),
            )
            .map((optionId) => node.options?.labelByOptionId[optionId] ?? "?");
    // A resposta escrita vale mais; sem ela, a subquestão de alternativas responde com as letras.
    const written = node.content.answerLatex.trim();
    const answer = written !== "" ? written : letters.join(", ");
    const nested = subquestionAnswerRows(node.children, here, parentHasOptions);
    const own =
      answer === "" && (parentHasOptions || nested.length > 0) ? [] : [{ path: here, answer }];
    return [...own, ...nested];
  });
}

/** A letra que uma posição recebe. Reexportado para a tela não recalcular por conta própria. */
export { optionLabelAt };
