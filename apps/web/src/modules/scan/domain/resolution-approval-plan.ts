import type { AnchorRole } from "@modules/assets/domain/node-anchors";
import { repartitionByLetters } from "@modules/questions/domain/subquestion-split";

import { answerLatex } from "./approval-latex";
import type { ProposedRegion } from "./proposal";
import { hasResolutionMark, joinResolution } from "./resolution-write";
import type { ScanItem } from "./scan-item";
import { foldText } from "./text";

/**
 * O plano da aprovação cruzada (ADR 0013): o que cada resolução do livro de resoluções escreve no
 * livro que ela resolve, calculado sem tocar em nada.
 *
 * É a primeira aprovação que **não cria nós**: ela escreve na Resolução de questões que já existem,
 * em outra publicação. O plano diz, para cada resolução, qual questão a recebe, o que vai para o
 * pai e o que vai para cada subquestão (pela letra, com o mesmo divisor que repartiu o enunciado),
 * e o que fica de fora — com o motivo, que a revisão da captura e o resumo mostram.
 */

/** Uma subquestão do livro resolvido, como a aprovação a vê. */
export interface ResolvableChild {
  readonly nodeId: string;
  readonly questionId: string;
  /** O rótulo do livro: "a)", "(a)". */
  readonly label: string | null;
  readonly solutionLatex: string;
}

/** Uma questão de primeiro nível do livro resolvido. */
export interface ResolvableQuestion {
  readonly nodeId: string;
  readonly questionId: string;
  /** O número impresso: "48". */
  readonly label: string | null;
  /** O capítulo em que ela está ("II"), quando se sabe. Só desempata. */
  readonly chapter: string | null;
  /**
   * Está na zona de exercícios — e não na de vestibulares, que reinicia a numeração: o "48." do
   * Complemento resolve o exercício 48, e o vol. 1 também tem a questão de vestibular 48.
   */
  readonly inExercises: boolean;
  readonly solutionLatex: string;
  readonly children: readonly ResolvableChild[];
}

export interface ResolvedBook {
  readonly publicationId: string;
  readonly title: string;
  readonly questions: readonly ResolvableQuestion[];
}

export interface ResolutionApprovalInput {
  readonly items: readonly ScanItem[];
  /** Aprovação em lote: os `AUTO_ACCEPTABLE` entram junto com os aceitos. */
  readonly includeSuggested: boolean;
  /** O livro que esta publicação resolve; `null` quando ela não diz qual. */
  readonly resolved: ResolvedBook | null;
}

/** Um texto a escrever na Resolução de uma questão. */
export interface ResolutionPart {
  readonly nodeId: string;
  readonly questionId: string;
  /** "48" para a questão, "48 a)" para a subquestão. */
  readonly label: string;
  /** O trecho do livro, sem a marca. */
  readonly piece: string;
  /** A Resolução inteira depois da junção. */
  readonly solutionLatex: string;
  readonly anchors: readonly ProposedRegion[];
  readonly sourceText: string;
}

export interface ResolutionStep {
  /** A resolução e o que ela dobra (subitens, figuras): é o que a aprovação marca. */
  readonly itemIds: readonly string[];
  readonly itemKey: string;
  readonly number: string;
  /** O nó da questão de primeiro nível: a marca que o item guarda. */
  readonly nodeId: string;
  /** A questão de quem são os recortes das figuras: a de primeiro nível, que compõe as filhas. */
  readonly ownerQuestionId: string;
  readonly parts: readonly ResolutionPart[];
  readonly cropAssetIds: readonly string[];
  /** Por que a questão vai para "Com problema": o texto não se repartiu como as subquestões pedem. */
  readonly flagged: string | null;
  /** Letras que o texto traz e a questão não tem, e outras observações que não impedem a escrita. */
  readonly notes: readonly string[];
}

export interface ResolutionApprovalPlan {
  readonly steps: readonly ResolutionStep[];
  /** O que não foi escrito, e por quê — aparece na revisão da captura e no resumo. */
  readonly skipped: readonly { readonly itemId: string; readonly reason: string }[];
  readonly flagged: readonly { readonly itemId: string; readonly decision: "problem"; readonly reason: string }[];
}

const hasText = (text: string): boolean => text.trim() !== "";

/** "48" e "48." são o mesmo número. */
const numberOf = (label: string | null): string | null => label?.trim().replace(/\.$/, "") ?? null;

/** A letra de um rótulo `a)`/`(a)`; os numerais e outras formas não têm. */
const letterOfLabel = (label: string | null): string | null => /^\(?([a-z])\)$/.exec(label?.trim() ?? "")?.[1] ?? null;

const sameChapter = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && foldText(a).replace(/\s+/g, "") === foldText(b).replace(/\s+/g, "");

export function planResolutionApproval(input: ResolutionApprovalInput): ResolutionApprovalPlan {
  const { items, resolved } = input;
  const steps: ResolutionStep[] = [];
  const skipped: { itemId: string; reason: string }[] = [];
  const flagged: { itemId: string; decision: "problem"; reason: string }[] = [];

  const eligible = (item: ScanItem) =>
    item.kind === "RESOLUTION" &&
    !item.documentNodeId &&
    (item.reviewState === "APPROVED" || (input.includeSuggested && item.reviewState === "AUTO_ACCEPTABLE"));
  const resolutions = [...items].filter(eligible).sort((a, b) => a.sortOrder - b.sortOrder);

  if (resolved === null) {
    for (const item of resolutions) {
      skipped.push({ itemId: item.id, reason: "esta publicação não diz qual livro resolve" });
    }
    return { steps, skipped, flagged };
  }

  const descendants = (item: ScanItem): ScanItem[] => {
    const direct = items.filter((candidate) => candidate.parentKey === item.key);
    return direct.flatMap((child) => [child, ...descendants(child)]);
  };

  // A mesma resolução duas vezes na varredura (um número lido em dobro): nenhuma das duas vale.
  const perNumber = new Map<string, ScanItem[]>();
  for (const item of resolutions) {
    const key = `${foldText(String(item.metadata["chapter"] ?? ""))}|${item.number ?? ""}`;
    perNumber.set(key, [...(perNumber.get(key) ?? []), item]);
  }
  const repeated = new Set<string>();
  for (const group of perNumber.values()) if (group.length > 1) group.forEach((item) => repeated.add(item.id));

  const written = new Set<string>();

  for (const item of resolutions) {
    const number = numberOf(item.number ?? item.originalLabel);
    if (number === null || number === "") {
      skipped.push({ itemId: item.id, reason: "a resolução não tem número" });
      continue;
    }
    if (repeated.has(item.id)) {
      skipped.push({ itemId: item.id, reason: `há mais de uma resolução ${number} nesta varredura` });
      continue;
    }

    const sameNumber = resolved.questions.filter((question) => numberOf(question.label) === number);
    let candidates = sameNumber.filter((question) => question.inExercises);
    if (candidates.length > 1) {
      const chapter = typeof item.metadata["chapter"] === "string" ? item.metadata["chapter"] : null;
      const narrowed = candidates.filter((question) => sameChapter(question.chapter, chapter));
      if (narrowed.length > 0) candidates = narrowed;
    }
    if (candidates.length === 0) {
      skipped.push({
        itemId: item.id,
        reason:
          sameNumber.length > 0
            ? `o ${number} de "${resolved.title}" é questão de vestibular, e o livro de resoluções não resolve vestibulares`
            : `não há exercício ${number} em "${resolved.title}"`,
      });
      continue;
    }
    if (candidates.length > 1) {
      skipped.push({ itemId: item.id, reason: `há ${candidates.length} exercícios ${number} em "${resolved.title}"` });
      continue;
    }
    const question = candidates[0]!;
    if (written.has(question.nodeId)) {
      skipped.push({ itemId: item.id, reason: `outra resolução já vai para o exercício ${number}` });
      continue;
    }

    const kids = descendants(item).filter((child) => child.reviewState !== "REJECTED");
    const figures = kids.filter((child) => child.kind === "FIGURE").sort((a, b) => a.sortOrder - b.sortOrder);
    const text = answerLatex(item, figures).trim();
    if (!hasText(text)) {
      skipped.push({ itemId: item.id, reason: `a resolução ${number} não tem texto` });
      continue;
    }

    // A resolução em letras: o prefixo e o que a letra diz. Sem subquestões, tudo vai à questão.
    const letterChildren = question.children.flatMap((child) => {
      const letter = letterOfLabel(child.label);
      return letter === null ? [] : [{ letter, child }];
    });
    const notes: string[] = [];
    let flaggedReason: string | null = null;
    let forParent = text;
    const forChildren = new Map<string, string>();

    if (question.children.length > 0) {
      const names = question.children.map((child) => child.label ?? "?").join(" ");
      if (letterChildren.length !== question.children.length) {
        flaggedReason = `a questão tem subquestões que não são por letra (${names}), e o texto do livro ficou inteiro nela`;
      } else {
        const split = repartitionByLetters(text, letterChildren.map((entry) => entry.letter));
        if (split.ok) {
          forParent = [split.prefix, ...split.leftover].filter(hasText).join("\n\n");
          for (const [letter, body] of split.byLetter) if (hasText(body)) forChildren.set(letter, body);
        } else {
          flaggedReason =
            split.why === "noMarkers"
              ? `a questão tem subquestões (${names}) e a resolução do livro não traz as letras: o texto ficou inteiro nela`
              : `${split.detail.replace(/\ba resposta\b/g, "a resolução")}: o texto ficou inteiro na questão`;
        }
      }
    }

    const anchorsOf = (regions: readonly ProposedRegion[]): ProposedRegion[] =>
      regions.map((region) => ({ ...region, role: "SOLUTION" as AnchorRole }));
    const itemOfLetter = (letter: string) =>
      kids.find((child) => child.kind === "ITEM" && (child.number ?? "").toLowerCase() === letter) ?? null;

    const parts: ResolutionPart[] = [];
    const addPart = (
      target: { nodeId: string; questionId: string; solutionLatex: string },
      label: string,
      piece: string,
      source: ScanItem,
    ) => {
      if (hasResolutionMark(target.solutionLatex)) {
        notes.push(`${label} já tem o texto do livro de resoluções`);
        return;
      }
      parts.push({
        nodeId: target.nodeId,
        questionId: target.questionId,
        label,
        piece,
        solutionLatex: joinResolution(target.solutionLatex, piece),
        anchors: anchorsOf(source.regions),
        sourceText: source.text,
      });
    };

    if (hasText(forParent)) addPart(question, number, forParent, item);
    for (const { letter, child } of letterChildren) {
      const body = forChildren.get(letter);
      if (body === undefined) continue;
      // A âncora da letra é a do ITEM que o scan achou, quando achou; senão, a da resolução inteira.
      const source = itemOfLetter(letter);
      addPart(child, `${number} ${child.label ?? letter + ")"}`, body, source && source.regions.length > 0 ? source : item);
    }

    if (parts.length === 0) {
      skipped.push({ itemId: item.id, reason: `o exercício ${number} já tem o texto do livro de resoluções` });
      continue;
    }

    written.add(question.nodeId);
    steps.push({
      itemIds: [item.id, ...kids.filter((child) => child.kind === "ITEM" || child.kind === "FIGURE").map((child) => child.id)],
      itemKey: item.key,
      number,
      nodeId: question.nodeId,
      ownerQuestionId: question.questionId,
      parts,
      cropAssetIds: figures.flatMap((figure) =>
        typeof figure.metadata["figureAsset"] === "string" ? [figure.metadata["figureAsset"]] : [],
      ),
      flagged: flaggedReason,
      notes,
    });
    if (flaggedReason !== null) flagged.push({ itemId: item.id, decision: "problem", reason: flaggedReason });
  }

  return { steps, skipped, flagged };
}
