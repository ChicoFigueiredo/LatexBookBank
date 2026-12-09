import type { AnchorRole } from "@modules/assets/domain/node-anchors";
import { repartitionByLetters } from "@modules/questions/domain/subquestion-split";

import { answerLatex } from "./approval-latex";
import type { ProposedRegion } from "./proposal";
import { isSectionGroup, sectionGroupOf, sectionKeyOf, type GroupPathEntry } from "./resolution-group";
import { guardedLatex, lettersOfDecoded, resolutionBody } from "./resolution-latex";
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
  /** A Resposta que ela já tem (a aprovação das respostas de fim de livro não escreve por cima). */
  readonly answerLatex?: string;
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
  /** A Resposta que ela já tem. */
  readonly answerLatex?: string;
  readonly children: readonly ResolvableChild[];
  /**
   * O número do grupo (`QUESTION_GROUP`) em que a questão está — o "N" do "Ejercicio N" —, quando o
   * livro resolvido organiza as questões em dois níveis: o grupo "N" e, dentro dele, a questão "k".
   * É o que a resolução de chave de dois níveis procura (ver `resolutionGroupOf`). Ausente no livro
   * de um nível só, como o *Fundamentos*.
   */
  readonly group?: string | null;
  /**
   * Os ancestrais da questão, do pai mais próximo ao mais longe. Serve ao livro de resoluções cujo
   * grupo é a **seção** ("2.4"): o livro resolvido não guarda o grupo num campo, ele está no título da
   * seção, no rótulo do grupo de exercícios e no capítulo (ver `resolution-group.ts`).
   */
  readonly groupPath?: readonly GroupPathEntry[];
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

/**
 * O grupo que uma resolução de dois níveis resolve (ADR 0013, chave "Ejercicio N, item k"): o perfil
 * do livro de resoluções o põe no `metadata` de cada resolução. Sem ele, a chave é o número só, e o
 * comportamento é o de sempre — o do *Fundamentos*.
 */
export function resolutionGroupOf(item: Pick<ScanItem, "metadata">): string | null {
  const group = item.metadata["resolutionGroup"];
  // O grupo de seção do Solucionario do Larson ("2.4", "P.1", "2.R"): não é o número de um exercício.
  const section = typeof group === "string" ? sectionGroupOf(group) : null;
  if (section !== null) return section;
  const digits = typeof group === "string" ? /\d+/.exec(group)?.[0] : undefined;
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
}

/**
 * O número de um rótulo do livro resolvido em dois níveis: "12", "Ejercicio 12" e "-3." dão 12 e 3. O rótulo
 * impresso "capítulo.número" ("2.15", o exercício 15 do capítulo 2, como no Young e Freedman) dá o número, 15:
 * o capítulo já é o grupo.
 */
const integerOf = (label: string | null): string | null => {
  const dotted = label === null ? undefined : /^\s*\d{1,3}\.(\d{1,4})\.?\s*$/.exec(label)?.[1];
  const digits = dotted ?? (label === null ? undefined : /\d+/.exec(label)?.[0]);
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};

/**
 * O LaTeX da resolução de dois níveis: o que o perfil montou da geometria da página (`latex`), quando
 * a visão não leu nada e a pessoa não mexeu — o `answerLatex` só conhece o texto cru da camada, e
 * numa fração "3 / 2 / 𝑥" ele escreveria a fração em três linhas.
 */
function twoLevelLatex(item: ScanItem, figures: readonly ScanItem[]): string {
  const own = item.reviewedLatex === null && item.reviewedText === null && item.mathResult === null;
  return own && !item.needsMath && item.latex !== null && item.latex.trim() !== "" && figures.length === 0
    ? item.latex
    : answerLatex(item, figures);
}

/** "48" no livro de um nível; "12-3" no de dois (o item 3 do exercício 12). */
const shownOf = (item: Pick<ScanItem, "metadata">, number: string): string => {
  const group = resolutionGroupOf(item);
  return group === null ? number : `${group}-${number}`;
};

/** O primeiro número arábico de um rótulo de capítulo: "Capítulo 5", "5" e "5 Energia" dão 5. */
const chapterNumberOf = (label: string): string | null => {
  const digits = /(?<!\d)(\d{1,2})(?!\d)/.exec(label)?.[1];
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};

/**
 * Os dois rótulos são do mesmo capítulo: iguais sem acento nem espaço ("II") ou, quando os dois trazem um
 * número arábico, o mesmo número — o livro de resoluções escreve "5" e o livro resolvido, "Capítulo 5"
 * (o Halliday: a chave é `<capítulo>:<número>`).
 */
const sameChapter = (a: string | null, b: string | null): boolean => {
  if (a === null || b === null) return false;
  if (foldText(a).replace(/\s+/g, "") === foldText(b).replace(/\s+/g, "")) return true;
  const numberA = chapterNumberOf(a);
  return numberA !== null && numberA === chapterNumberOf(b);
};

/**
 * O plano da aprovação cruzada, com o que sobra: toda figura que nenhuma resolução escrita leva
 * fica de fora **com o motivo** (`unownedFigures`). Antes, ela sumia sem aviso, e a varredura ficava
 * pronta para sempre, sem ninguém saber por quê.
 */
export function planResolutionApproval(input: ResolutionApprovalInput): ResolutionApprovalPlan {
  const plan = planResolutionSteps(input);
  const skipped = [...plan.skipped, ...unownedFigures(input.items, plan)];
  return { ...plan, skipped };
}

/**
 * As figuras sem dono: as que a aprovação não leva para lugar nenhum e que não estavam rejeitadas
 * nem aprovadas. Três causas, cada uma com o seu motivo:
 *
 * - **sem resolução**: a figura está sob o capítulo (ou solta), porque nenhuma resolução a abre — o
 *   texto da página não foi lido como resolução;
 * - **resolução recusada**: a dona não foi escrita, e o motivo dela é o da figura;
 * - **resolução já aprovada**: a dona entrou antes, sem a figura, e a aprovação não reescreve texto.
 */
function unownedFigures(
  items: readonly ScanItem[],
  plan: ResolutionApprovalPlan,
): { itemId: string; reason: string }[] {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const carried = new Set(plan.steps.flatMap((step) => step.itemIds));
  const refused = new Map(plan.skipped.map((entry) => [entry.itemId, entry.reason]));

  const out: { itemId: string; reason: string }[] = [];
  for (const figure of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (figure.kind !== "FIGURE" || figure.documentNodeId || figure.reviewState === "REJECTED") continue;
    if (carried.has(figure.id) || refused.has(figure.id)) continue;

    const what = `a figura da p. ${figure.pageNumber}`;
    const owner = figure.parentKey === null ? undefined : byKey.get(figure.parentKey);
    let reason: string;
    if (owner?.kind === "RESOLUTION") {
      const shown = shownOf(owner, numberOf(owner.number ?? owner.originalLabel) ?? "?");
      const why = refused.get(owner.id);
      reason = owner.documentNodeId
        ? `${what} é da resolução ${shown}, que já foi aprovada sem ela`
        : why !== undefined
          ? `${what} é da resolução ${shown}, que não foi escrita: ${why}`
          : `${what} é da resolução ${shown}, que ainda não foi aceita`;
    } else if (owner?.kind === "CHAPTER") {
      reason = `${what} está sob o capítulo ${owner.number ?? owner.title ?? "?"} e nenhuma resolução a abre: o texto dessa página não foi lido como resolução`;
    } else {
      reason = `${what} não tem resolução: nenhuma resolução a abre`;
    }
    out.push({ itemId: figure.id, reason });
  }
  return out;
}

function planResolutionSteps(input: ResolutionApprovalInput): ResolutionApprovalPlan {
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
    const group = resolutionGroupOf(item);
    const key =
      group !== null ? `grupo ${group}|${item.number ?? ""}` : `${foldText(String(item.metadata["chapter"] ?? ""))}|${item.number ?? ""}`;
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
      skipped.push({ itemId: item.id, reason: `há mais de uma resolução ${shownOf(item, number)} nesta varredura` });
      continue;
    }

    const group = resolutionGroupOf(item);
    /** Como a resolução aparece para a pessoa: "48", ou "12-3" no livro de dois níveis. */
    const shown = shownOf(item, number);
    const bySection = group !== null && isSectionGroup(group);
    const destino =
      group === null ? `exercício ${number}` : bySection ? `exercício ${number} da seção ${group}` : `item ${number} do exercício ${group}`;
    let candidates: ResolvableQuestion[];
    if (group !== null) {
      // Dois níveis: a questão "k" do grupo "N" — ou, no livro de seções, do grupo "2.4". Não há zona
      // de vestibulares nem capítulo a desempatar.
      const wanted = integerOf(number);
      const inGroup = resolved.questions.filter((question) =>
        bySection ? sectionKeyOf(question.groupPath ?? []) === group : integerOf(question.group ?? null) === group,
      );
      candidates = inGroup.filter((question) => integerOf(question.label) === wanted);
      if (candidates.length === 0) {
        const where = bySection ? `a seção ${group}` : `o exercício ${group}`;
        skipped.push({
          itemId: item.id,
          reason:
            inGroup.length > 0
              ? `${where} de "${resolved.title}" não tem o ${bySection ? "exercício" : "item"} ${number}`
              : `não há ${bySection ? `seção ${group}` : `exercício ${group}`} em "${resolved.title}"`,
        });
        continue;
      }
    } else {
      const sameNumber = resolved.questions.filter((question) => numberOf(question.label) === number);
      candidates = sameNumber.filter((question) => question.inExercises);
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
    }
    if (candidates.length > 1) {
      skipped.push({ itemId: item.id, reason: `há ${candidates.length} ${group !== null ? `itens ${number} no exercício ${group}` : `exercícios ${number}`} em "${resolved.title}"` });
      continue;
    }
    const question = candidates[0]!;
    if (written.has(question.nodeId)) {
      skipped.push({ itemId: item.id, reason: `outra resolução já vai para o ${destino}` });
      continue;
    }

    const kids = descendants(item).filter((child) => child.reviewState !== "REJECTED");
    const figures = kids.filter((child) => child.kind === "FIGURE").sort((a, b) => a.sortOrder - b.sortOrder);
    // O texto passa pelas travas (`latex-guard.ts`): o que a visão devolveu e não compila não entra.
    const body = group !== null ? guardedLatex(twoLevelLatex(item, figures).trim(), item, figures) : resolutionBody(item, figures);
    const text = body.latex.trim();
    if (!hasText(text)) {
      skipped.push({ itemId: item.id, reason: `a resolução ${shown} não tem texto` });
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

    // A letra que o texto decodificado mostra e que a resolução repartida não tem: a visão a perdeu.
    const lost: string[] = [];
    if (flaggedReason === null && question.children.length > 0) {
      const seen = new Set([...lettersOfDecoded(item), ...kids.flatMap((child) => (child.kind === "ITEM" && /^[a-z]$/i.test(child.number ?? "") ? [(child.number ?? "").toLowerCase()] : []))]);
      for (const { letter } of letterChildren) if (seen.has(letter) && !forChildren.has(letter)) lost.push(`letra ${letter} sem resolução`);
    }
    const reasons = [flaggedReason, ...body.problems, ...lost].filter((reason): reason is string => reason !== null);
    flaggedReason = reasons.length > 0 ? reasons.join("; ") : null;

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

    if (hasText(forParent)) addPart(question, shown, forParent, item);
    for (const { letter, child } of letterChildren) {
      const body = forChildren.get(letter);
      if (body === undefined) continue;
      // A âncora da letra é a do ITEM que o scan achou, quando achou; senão, a da resolução inteira.
      const source = itemOfLetter(letter);
      addPart(child, `${shown} ${child.label ?? letter + ")"}`, body, source && source.regions.length > 0 ? source : item);
    }

    if (parts.length === 0) {
      skipped.push({ itemId: item.id, reason: `o ${destino} já tem o texto do livro de resoluções` });
      continue;
    }

    written.add(question.nodeId);
    steps.push({
      itemIds: [item.id, ...kids.filter((child) => child.kind === "ITEM" || child.kind === "FIGURE").map((child) => child.id)],
      itemKey: item.key,
      number: shown,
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
