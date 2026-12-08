import type { AnchorRole } from "@modules/assets/domain/node-anchors";
import { repartitionByLetters } from "@modules/questions/domain/subquestion-split";

import { answerLatex } from "./approval-latex";
import { latexProblem } from "./latex-guard";
import type { ProposedRegion } from "./proposal";
import type { ResolvedBook } from "./resolution-approval-plan";
import type { ScanItem } from "./scan-item";

/**
 * O plano da aprovação das respostas do fim do livro (ADR 0017): o que cada resposta impressa em
 * "Respuestas a los ejercicios" grava na Resposta da questão **já aprovada** do mesmo livro, calculado
 * sem tocar em nada.
 *
 * Como a aprovação do livro de resoluções (ADR 0013), esta não cria nós: ela escreve numa questão que
 * existe. A diferença é o destino — a Resposta, e não a Resolução — e a fonte: o livro é o mesmo.
 *
 * A chave é "Ejercicio N, item k" (`metadata.answerGroup` e o número do item). O que não casa não se
 * perde: vai para a revisão da captura, com o motivo, e a questão que não casa fica como está.
 */

export interface AnswerApprovalInput {
  readonly items: readonly ScanItem[];
  /** Aprovação em lote: os `AUTO_ACCEPTABLE` entram junto com os aceitos. */
  readonly includeSuggested: boolean;
  /** O livro cujas questões recebem a resposta (o mesmo da varredura); `null` quando não há. */
  readonly book: ResolvedBook | null;
}

/** Uma Resposta a escrever: a da questão, ou a da subquestão pela letra. */
export interface AnswerPart {
  readonly nodeId: string;
  readonly questionId: string;
  /** "12-3" para a questão, "12-3 a)" para a subquestão. */
  readonly label: string;
  readonly answerLatex: string;
}

export interface AnswerStep {
  /** O item da resposta: é o que a aprovação marca. */
  readonly itemIds: readonly string[];
  readonly itemKey: string;
  /** Como a resposta aparece para a pessoa: "12-3" (o item 3 do exercício 12). */
  readonly shown: string;
  /** O nó da questão de primeiro nível: a marca que o item guarda. */
  readonly nodeId: string;
  readonly parts: readonly AnswerPart[];
  readonly anchors: readonly ProposedRegion[];
  readonly sourceText: string;
  /** Observações que não impedem a escrita (a questão se dividiu, a resposta ficou inteira no pai). */
  readonly notes: readonly string[];
}

export interface AnswerApprovalPlan {
  readonly steps: readonly AnswerStep[];
  /** O que não foi escrito, e por quê — aparece na revisão da captura e no resumo. */
  readonly skipped: readonly { readonly itemId: string; readonly reason: string }[];
}

/** Quem é uma resposta de fim de livro: a que leva a chave "Ejercicio N" (`metadata.answerGroup`). */
export const isBookAnswer = (item: Pick<ScanItem, "kind" | "metadata">): boolean =>
  item.kind === "ANSWER" && typeof item.metadata["answerGroup"] === "string";

const integerOf = (value: string | null | undefined): string | null => {
  const digits = value === null || value === undefined ? undefined : /\d+/.exec(value)?.[0];
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};

/**
 * A chave do conjunto: o número do exercício ("12") ou, quando o livro numera os conjuntos por seção, o rótulo
 * inteiro ("1.1", "P.2", "3.R") — "1.1" e "1.4" não são o mesmo conjunto (*Cálculo* de Larson e Edwards).
 */
const groupKeyOf = (value: string | null | undefined): string | null => {
  const dotted = /^\s*([A-Za-z0-9]{1,3}\.[A-Za-z0-9]{1,3})\s*$/.exec(value ?? "")?.[1];
  return dotted === undefined ? integerOf(value) : dotted.toUpperCase();
};

const hasText = (text: string): boolean => text.trim() !== "";

/** A letra de um rótulo `a)`/`(a)`; os numerais e outras formas não têm. */
const letterOfLabel = (label: string | null): string | null => /^\(?([a-z])\)$/.exec(label?.trim() ?? "")?.[1] ?? null;

/**
 * O LaTeX da resposta: o que a pessoa revisou ou a visão leu, senão o que a geometria montou
 * (`latex` do perfil). O `answerLatex` sozinho só conhece o texto cru da camada, e numa fração
 * "3 / 2 / 𝑥" ele a escreveria em três linhas.
 */
function bodyOf(item: ScanItem): { readonly latex: string; readonly problem: string | null } | { readonly missing: string } {
  const own = item.reviewedLatex === null && item.reviewedText === null && item.mathResult === null;
  if (own && item.needsMath) return { missing: "a resposta precisa da visão e ainda não foi reconhecida" };
  const raw = own && item.latex !== null && item.latex.trim() !== "" ? item.latex.trim() : answerLatex(item, []);
  const text = raw.trim();
  if (!hasText(text)) return { missing: "a resposta não tem texto" };
  return { latex: text, problem: latexProblem(text) };
}

export function planAnswerApproval(input: AnswerApprovalInput): AnswerApprovalPlan {
  const { items, book } = input;
  const steps: AnswerStep[] = [];
  const skipped: { itemId: string; reason: string }[] = [];

  const eligible = (item: ScanItem) =>
    isBookAnswer(item) &&
    !item.documentNodeId &&
    (item.reviewState === "APPROVED" || (input.includeSuggested && item.reviewState === "AUTO_ACCEPTABLE"));
  const answers = items.filter(eligible).sort((a, b) => a.sortOrder - b.sortOrder);

  if (book === null) {
    for (const item of answers) skipped.push({ itemId: item.id, reason: "não há livro para receber as respostas" });
    return { steps, skipped };
  }

  // A mesma resposta duas vezes na varredura (um número lido em dobro): nenhuma das duas vale.
  const perKey = new Map<string, ScanItem[]>();
  for (const item of answers) {
    const key = `${groupKeyOf(String(item.metadata["answerGroup"]))}|${integerOf(item.number)}`;
    perKey.set(key, [...(perKey.get(key) ?? []), item]);
  }
  const repeated = new Set<string>();
  for (const group of perKey.values()) if (group.length > 1) group.forEach((item) => repeated.add(item.id));

  const written = new Set<string>();

  for (const item of answers) {
    const group = groupKeyOf(String(item.metadata["answerGroup"]));
    const number = integerOf(item.number ?? item.originalLabel);
    if (group === null || number === null) {
      skipped.push({ itemId: item.id, reason: "a resposta não tem o número do exercício e do item" });
      continue;
    }
    const shown = `${group}-${number}`;
    const where = `item ${number} do exercício ${group}`;
    if (repeated.has(item.id)) {
      skipped.push({ itemId: item.id, reason: `há mais de uma resposta ${shown} nesta varredura` });
      continue;
    }

    const inGroup = book.questions.filter((question) => groupKeyOf(question.group ?? null) === group);
    const candidates = inGroup.filter((question) => integerOf(question.label) === number);
    if (candidates.length === 0) {
      skipped.push({
        itemId: item.id,
        reason: inGroup.length > 0 ? `o exercício ${group} de "${book.title}" não tem o item ${number}` : `não há exercício ${group} em "${book.title}"`,
      });
      continue;
    }
    if (candidates.length > 1) {
      skipped.push({ itemId: item.id, reason: `há ${candidates.length} itens ${number} no exercício ${group} de "${book.title}"` });
      continue;
    }
    const question = candidates[0]!;
    if (written.has(question.nodeId)) {
      skipped.push({ itemId: item.id, reason: `outra resposta já vai para o ${where}` });
      continue;
    }

    const body = bodyOf(item);
    if ("missing" in body) {
      skipped.push({ itemId: item.id, reason: body.missing });
      continue;
    }
    if (body.problem !== null) {
      skipped.push({ itemId: item.id, reason: `o LaTeX da resposta não compila (${body.problem})` });
      continue;
    }
    const text = body.latex;

    // A Resposta que a questão já tem não se toca: foi escrita à mão, ou por esta mesma aprovação antes.
    const letterChildren = question.children.flatMap((child) => {
      const letter = letterOfLabel(child.label);
      return letter === null ? [] : [{ letter, child }];
    });
    const notes: string[] = [];
    let forParent = text;
    const forChildren = new Map<string, string>();
    if (question.children.length > 0) {
      const names = question.children.map((child) => child.label ?? "?").join(" ");
      if (letterChildren.length !== question.children.length) {
        notes.push(`a questão tem subquestões que não são por letra (${names}): a resposta ficou inteira nela`);
      } else {
        const split = repartitionByLetters(text, letterChildren.map((entry) => entry.letter));
        if (split.ok) {
          forParent = [split.prefix, ...split.leftover].filter(hasText).join("\n\n");
          for (const [letter, piece] of split.byLetter) if (hasText(piece)) forChildren.set(letter, piece);
        } else {
          notes.push(`a questão tem subquestões (${names}) e a resposta não se reparte pelas letras: ficou inteira nela`);
        }
      }
    }

    const parts: AnswerPart[] = [];
    const add = (target: { nodeId: string; questionId: string; answerLatex?: string }, label: string, piece: string) => {
      if (hasText(target.answerLatex ?? "")) {
        notes.push(`${label} já tem resposta`);
        return;
      }
      parts.push({ nodeId: target.nodeId, questionId: target.questionId, label, answerLatex: piece });
    };
    if (hasText(forParent)) add(question, shown, forParent);
    for (const { letter, child } of letterChildren) {
      const piece = forChildren.get(letter);
      if (piece !== undefined) add(child, `${shown} ${child.label ?? `${letter})`}`, piece);
    }
    if (parts.length === 0) {
      skipped.push({ itemId: item.id, reason: `o ${where} já tem resposta` });
      continue;
    }

    written.add(question.nodeId);
    steps.push({
      itemIds: [item.id],
      itemKey: item.key,
      shown,
      nodeId: question.nodeId,
      parts,
      anchors: item.regions.map((region) => ({ ...region, role: "ANSWER" as AnchorRole })),
      sourceText: item.text,
      notes,
    });
  }

  return { steps, skipped };
}
