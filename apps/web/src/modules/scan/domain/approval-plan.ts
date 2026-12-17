import type { NormalizedBox } from "@/shared/geometry/normalized-box";
import type { AnchorRole } from "@modules/assets/domain/node-anchors";
import type { NodeKind } from "@modules/document-tree/domain/node-kind";
// Os plugins se registram ao serem importados, e é o plugin que diz se o tipo tem alternativas.
import "@modules/questions/domain/plugins";
import { isQuestionType, type QuestionType } from "@modules/questions/domain/question-type";
import { optionsOf, pluginFor, subquestionReadingOf } from "@modules/questions/domain/question-type-plugin";
import { marksOfDecision, type SubquestionMarks } from "@modules/questions/domain/subquestion-marks";
import { resolveDoubtful } from "@modules/questions/domain/subquestion-arbitration";
import { partialItemsSplit } from "./partial-items-split";
import { decideSubquestions, type SplitInput, type SubquestionDecision } from "@modules/questions/domain/subquestion-split";

import {
  answerLatex,
  answerLetter,
  bodyPieceLatex,
  contentLatex,
  exampleBody,
  exampleTitle,
  headingTitle,
  questionLatex,
  withBookParts,
  type QuestionLatex,
} from "./approval-latex";
import { boxRect } from "@/shared/geometry/normalized-box";
import { blockReadings, captureMarks, guardCapture, type BlockReading } from "./capture-guard";
import { intersectionOverUnion } from "./geometry";
import { kindsWhere, SCAN_KIND_TRAITS, SCAN_KINDS, type ProposedRegion, type ScanKind } from "./proposal";
import type { ScanItem } from "./scan-item";
import { foldText } from "./text";
import { verdictOf } from "./structure-verdict";

/**
 * O plano da aprovação (Fase 8 do prompt 03 · D53 · ADR 0002): o que cada item aceito vira no
 * acervo, calculado sem tocar em nada. A infraestrutura executa o plano numa transação só.
 *
 * Três regras que o plano garante:
 * - **o filho só entra com o pai** aprovado ou já no acervo — um exercício não nasce solto porque o
 *   capítulo dele ainda está em revisão;
 * - **nada entra duas vezes** — o capítulo que já existe no destino é reaproveitado, e o item cujas
 *   âncoras coincidem com as de um nó que já existe fica marcado *já no acervo*;
 * - **item rejeitado some do caminho**, e os filhos dele sobem para o avô.
 */

export interface ExistingNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: NodeKind;
  readonly title: string | null;
  readonly originalLabel: string | null;
}

export interface ExistingAnchor {
  readonly nodeId: string;
  readonly pageNumber: number;
  readonly box: NormalizedBox;
  /** O papel da âncora no nó (`AnchorRole`): é o que diz se ela é do nó ou de um trecho que ele recebeu. */
  readonly role: string;
  /** A âncora aponta para um recorte gravado — é a marca que a figura aprovada deixa. */
  readonly cropped: boolean;
}

export type NodeRef =
  | { readonly type: "existing"; readonly id: string }
  | { readonly type: "planned"; readonly ref: string }
  | { readonly type: "root" };

export interface PlannedQuestion {
  readonly type: QuestionType;
  readonly statementLatex: string;
  /** A resolução impressa no livro, quando o exercício vem com ela; vazio quando não vem. */
  readonly solutionLatex: string;
  readonly originalLatex: string;
  readonly options: readonly string[];
  /** Só da subquestão (ADR 0012): as alternativas do pai a citam, e ela entra sempre. */
  readonly boundToParent: boolean;
  /**
   * Por que a questão vai para "Com problema": o divisor achou que ela tem partes e não soube
   * separá-las por inteiro (resposta V/F sem letra, letra faltando…). O que se reparte, reparte: o
   * enunciado se divide e a resposta que não casa com as letras fica inteira no pai.
   */
  readonly flagged: string | null;
  /**
   * As tags e o motivo na história de revisões (`subquestoes-auto`, `subquestoes-revisar`): a marca
   * que dura depois de uma revalidação apagar o "Com problema". Só da questão-pai.
   */
  readonly marks: SubquestionMarks | null;
}

export type ApprovalStep =
  | {
      readonly type: "createNode";
      readonly ref: string;
      readonly itemIds: readonly string[];
      readonly parent: NodeRef;
      readonly kind: NodeKind;
      readonly title: string | null;
      readonly originalLabel: string | null;
      readonly anchors: readonly ProposedRegion[];
      readonly sourceText: string;
      readonly question: PlannedQuestion | null;
      /** O corpo do nó, quando ele nasce com texto: hoje só o exemplo (D56). */
      readonly body: string | null;
      /**
       * Onde o nó entra entre os irmãos, pela ordem do livro (#248, CAP-04): logo depois do irmão
       * que o precede no livro e já tem nó, ou, sem ele, logo antes do que o segue. Os dois
       * `null`: no fim, como antes. Na aprovação em rodadas, o exercício 3 aprovado depois do 4
       * entrava depois dele.
       */
      readonly placeAfter: NodeRef | null;
      readonly placeBefore: NodeRef | null;
    }
  | { readonly type: "reuseNode"; readonly itemIds: readonly string[]; readonly nodeId: string }
  | {
      readonly type: "appendBody";
      readonly itemIds: readonly string[];
      readonly target: NodeRef;
      readonly latex: string;
      readonly anchors: readonly ProposedRegion[];
      readonly sourceText: string;
      /** O recorte já gravado, quando é figura (D58): a âncora passa a apontar para o arquivo. */
      readonly cropAssetId: string | null;
      /**
       * Os trechos que já estão no corpo e vêm **depois** deste no livro, na ordem do livro
       * (#248, CAP-04). O trecho entra antes do primeiro que o escritor achar; sem nenhum, no fim.
       */
      readonly followedBy: readonly string[];
    }
  | {
      /**
       * Texto que pertence a uma **questão**, e não a um nó estrutural: a figura do exercício, o
       * gráfico da questão do ENEM (#246, D58). Vai para o enunciado — o nó QUESTION não tem corpo
       * (`canHaveBody`), e o que se escrevia lá nenhuma tela mostrava.
       */
      readonly type: "appendStatement";
      readonly itemIds: readonly string[];
      /** O nó da questão — criado nesta aprovação ou já no acervo. */
      readonly target: NodeRef;
      readonly latex: string;
      readonly anchors: readonly ProposedRegion[];
      readonly sourceText: string;
      readonly cropAssetId: string | null;
      /** Como no `appendBody`: o que já está no enunciado e vem depois deste trecho no livro. */
      readonly followedBy: readonly string[];
      /**
       * A questão de quem é o arquivo do recorte, quando não é a do `target`: a figura de uma
       * subquestão é carregada pela compilação do **pai**, que compõe as filhas no próprio
       * enunciado. Sem isto o `\includegraphics` da filha não achava o arquivo.
       */
      readonly assetsTo: NodeRef | null;
    }
  | { readonly type: "alreadyInCollection"; readonly itemIds: readonly string[]; readonly nodeId: string }
  | {
      /**
       * A resposta que o livro imprime nas páginas de respostas (D77), na questão do mesmo número.
       * Com a letra, marca a alternativa correta; sem ela — ou sem alternativas —, vai à Resposta.
       */
      readonly type: "setAnswer";
      readonly itemIds: readonly string[];
      /** O nó da questão — criado nesta aprovação ou numa rodada anterior da mesma execução. */
      readonly target: NodeRef;
      readonly answerLatex: string;
      readonly correctLetter: string | null;
      /**
       * A questão dividida em subquestões: a resposta de cada filha, pelo rótulo do livro, e o que
       * sobra no pai. Sem filha com o rótulo (a questão entrou numa versão anterior do perfil), a
       * resposta inteira vai ao pai, como sempre foi.
       */
      readonly parts: readonly { readonly label: string; readonly answerLatex: string }[];
      readonly parentAnswerLatex: string;
      readonly anchors: readonly ProposedRegion[];
      readonly sourceText: string;
      /** Os recortes das figuras da resposta, que passam a ser da questão. */
      readonly cropAssetIds: readonly string[];
    };

export interface ApprovalPlan {
  readonly steps: readonly ApprovalStep[];
  readonly skipped: readonly { readonly itemId: string; readonly reason: string }[];
  /** As questões que entram em "Com problema", e por quê (`problem` ou `doubtful` do divisor). */
  readonly flagged: readonly {
    readonly itemId: string;
    readonly decision: "problem" | "doubtful";
    readonly reason: string;
  }[];
  /**
   * As questões cujo enunciado o divisor não decidiu pelo texto (`doubtful`), antes de qualquer
   * veredito da IA: é a lista que a passada de estrutura leva ao modelo de visão.
   */
  readonly doubtful: readonly DoubtfulQuestion[];
}

/** Uma questão `doubtful` do divisor, com o que a IA precisa para olhá-la. */
export interface DoubtfulQuestion {
  readonly itemId: string;
  readonly input: SplitInput;
  readonly decision: Extract<SubquestionDecision, { readonly kind: "doubtful" }>;
}

/**
 * O que a aprovação precisa do perfil — e só isto (ADR 0008).
 *
 * Levar o `CaptureProfile` inteiro aqui escondia um fato útil: o plano não chama gancho nenhum,
 * não classifica linha, não decide quem contém quem. Ele lê três dados. Dizer isso no tipo é o
 * que permite aprovar uma proposta pronta com o **retrato** do perfil, depois que o perfil vivo
 * saiu do registro.
 */
export interface ApprovalProfile {
  readonly id: string;
  readonly version: number;
  readonly defaultQuestionType: QuestionType;
}

export interface ApprovalInput {
  readonly items: readonly ScanItem[];
  readonly profile: ApprovalProfile;
  readonly destinationId: string | null;
  /** Aprovação em lote: os `AUTO_ACCEPTABLE` entram junto com os aceitos (§37). */
  readonly includeSuggested: boolean;
  readonly existingNodes: readonly ExistingNode[];
  readonly existingAnchors: readonly ExistingAnchor[];
}

/** Quantas alternativas uma questão precisa ter para ser de múltipla escolha — ver a aprovação. */
export const MIN_ALTERNATIVES = 4;

/**
 * Sobreposição (interseção sobre união), na mesma página, a partir da qual a âncora "já está no
 * acervo" (D53). Simétrica de propósito: é "o mesmo lugar", e não "um dentro do outro" (#247).
 */
export const DUPLICATE_OVERLAP = 0.8;

/** O que a aprovação faz de cada tipo vem da tabela de traços (`SCAN_KIND_TRAITS`). */
const NODE_KIND: Partial<Record<ScanKind, NodeKind>> = Object.fromEntries(
  SCAN_KINDS.flatMap((kind) => {
    const nodeKind = SCAN_KIND_TRAITS[kind].nodeKind;
    return nodeKind === null ? [] : [[kind, nodeKind]];
  }),
);

const BODY_KINDS = kindsWhere((traits) => traits.approvesAs === "body");
const QUESTION_KINDS = kindsWhere((traits) => traits.approvesAs === "question");
const FOLDED_KINDS = kindsWhere((traits) => traits.approvesAs === "folded");
const ANSWER_KINDS = kindsWhere((traits) => traits.approvesAs === "answer");

/** O item está no mesmo lugar da âncora: mesma página, e interseção sobre união acima do limite. */
const coincides = (item: ScanItem, anchor: ExistingAnchor): boolean =>
  item.regions.some(
    (region) =>
      region.pageNumber === anchor.pageNumber &&
      intersectionOverUnion(boxRect(region.box), boxRect(anchor.box)) >= DUPLICATE_OVERLAP,
  );

const sameText = (a: string | null, b: string | null) =>
  a !== null && b !== null && foldText(a) === foldText(b);

const hasText = (text: string): boolean => text.trim() !== "";

/** O texto sem a primeira ocorrência de `piece`, com as linhas em branco que sobraram juntas. */
const without = (text: string, piece: string): string =>
  text.replace(piece, "").replace(/\n{3,}/g, "\n\n").trim();

/** A letra de um rótulo `a)`/`(a)` do livro, ou `null` para numeral e outras formas. */
const letterOfLabel = (label: string): string | null => /^\(?([a-z])\)$/.exec(label.trim())?.[1] ?? null;

/** A letra de um ITEM do scan: o `a)` que o perfil achou. */
const letterOfItem = (item: ScanItem): string | null =>
  /^\(?([a-z])\)?$/i.exec((item.number ?? item.originalLabel ?? "").trim())?.[1]?.toLowerCase() ?? null;

/** Uma subquestão a criar: o rótulo do livro, o que ela guarda e o ITEM do scan de onde veio, se veio. */
interface PlannedSubquestion {
  readonly label: string;
  readonly question: PlannedQuestion;
  readonly item: ScanItem | null;
}

/**
 * O que o divisor decidiu para uma questão, já em forma de plano (ADR 0012).
 *
 * Calculado **uma vez por questão** e lido por três passos — o que cria a questão, o que grava a
 * resposta e o que acrescenta a figura —, que podem cair em rodadas diferentes da aprovação. A
 * decisão só depende do que a varredura guardou, e por isso é a mesma em todas.
 */
interface QuestionPlan {
  readonly question: PlannedQuestion;
  readonly children: readonly ScanItem[];
  readonly decision: SubquestionDecision;
  readonly subquestions: readonly PlannedSubquestion[];
  /** A figura do exercício vai à filha de índice `n` ou, com `null`, fica no pai. */
  readonly figureHome: ReadonlyMap<string, number | null>;
  /** A letra da alternativa correta, quando a lista a)–e) virou múltipla escolha. */
  readonly correctLetter: string | null;
  /** A resposta que o livro imprime no próprio item, depois de "R."; vazia nos outros perfis. */
  readonly bookAnswerLatex: string;
}

export function planApproval(input: ApprovalInput): ApprovalPlan {
  const { items, profile } = input;
  const byKey = new Map(items.map((item) => [item.key, item]));
  const resolved = new Map<string, NodeRef>();
  const steps: ApprovalStep[] = [];
  const skipped: { itemId: string; reason: string }[] = [];
  const flagged: { itemId: string; decision: "problem" | "doubtful"; reason: string }[] = [];
  const doubtful: DoubtfulQuestion[] = [];
  const destination: NodeRef = input.destinationId
    ? { type: "existing", id: input.destinationId }
    : { type: "root" };

  const eligible = (item: ScanItem) =>
    !item.documentNodeId &&
    (item.reviewState === "APPROVED" || (input.includeSuggested && item.reviewState === "AUTO_ACCEPTABLE"));

  /*
    O item já materializado serve de pai só se o nó dele continua no acervo (#247, CAP-12).

    A exclusão lógica no editor não mexe no item, que segue marcado com o nó. Sem esta conferência,
    o filho aprovado depois nascia dentro de um nó da lixeira — invisível na árvore, e contado como
    criado no resumo.
  */
  const alive = new Set(input.existingNodes.map((node) => node.id));
  const blockedByTrash = new Set<string>();
  for (const item of items) {
    if (!item.documentNodeId) continue;
    if (alive.has(item.documentNodeId)) resolved.set(item.key, { type: "existing", id: item.documentNodeId });
    else blockedByTrash.add(item.key);
  }

  const parentItem = (item: ScanItem) => (item.parentKey ? (byKey.get(item.parentKey) ?? null) : null);

  /** O pai que conta: o mais próximo que não foi rejeitado — os filhos do rejeitado sobem. */
  const effectiveParent = (item: ScanItem): ScanItem | null => {
    let parent = parentItem(item);
    while (parent && parent.reviewState === "REJECTED") parent = parentItem(parent);
    return parent;
  };

  const containerFor = (item: ScanItem): NodeRef | null => {
    const parent = effectiveParent(item);
    return parent ? (resolved.get(parent.key) ?? null) : destination;
  };

  /*
    O item cujas âncoras coincidem com as de um nó que já existe está "já no acervo".

    Duas travas contra o falso positivo da aprovação em rodadas (#247), em que o exercício
    aprovado na segunda rodada virava "já no acervo" apontando para o **grupo** — e nenhuma questão
    era criada: coincidir é interseção sobre união, e não estar contido; e cada tipo de item só se
    compara com o tipo de âncora que ele deixaria (`comparable`, logo abaixo).
  */
  const kindOfNode = new Map(input.existingNodes.map((node) => [node.id, node.kind]));
  /** As questões criadas nesta aprovação, pelo `ref` do passo que as cria. */
  const plannedQuestions = new Set<string>();
  const isQuestionNode = (ref: NodeRef): boolean =>
    ref.type === "planned" ? plannedQuestions.has(ref.ref) : ref.type === "existing" && kindOfNode.get(ref.id) === "QUESTION";
  /*
    Com que âncora cada tipo de item pode coincidir.

    Questão e exercício, com âncora de nó de questão. O que vai para o corpo ou para o enunciado,
    com a âncora que ele mesmo deixou ao entrar: a figura, de ilustração com o recorte; o texto, de continuação
    num nó que não é questão. Coincidir com âncora **estrutural** não diz nada — no Fundamentos, a
    figura que ocupa sozinha a página de continuação do exercício 406 coincidia com a âncora do
    próprio exercício, e virava "já no acervo" sem ter entrado em lugar nenhum.
  */
  const comparable = (item: ScanItem, anchor: ExistingAnchor): boolean => {
    const nodeKind = kindOfNode.get(anchor.nodeId);
    if (QUESTION_KINDS.has(item.kind)) return nodeKind === "QUESTION";
    // Ilustração **com arquivo**: o pedaço sem texto da extensão de um item também ganha o papel de
    // ilustração (structure.ts) — no Fundamentos, o grupo de exercícios que avança sobre a faixa
    // que abre o capítulo seguinte —, e coincidir com ele não é a figura ter entrado.
    if (item.kind === "FIGURE") return anchor.role === "ILLUSTRATION" && anchor.cropped;
    return anchor.role === "CONTINUATION" && nodeKind !== "QUESTION";
  };
  const duplicateOf = (item: ScanItem): string | null => {
    const match = input.existingAnchors.find((anchor) => comparable(item, anchor) && coincides(item, anchor));
    return match?.nodeId ?? null;
  };

  /** Alguma âncora do item coincide com uma do nó — o mesmo lugar do mesmo PDF. */
  const sameSpot = (item: ScanItem, nodeId: string): boolean =>
    input.existingAnchors.some((anchor) => anchor.nodeId === nodeId && coincides(item, anchor));

  /*
    O título que já existe no destino é o deste item? (D53: "mesmo rótulo e título", #247 SPG-04)

    Com número, o rótulo **e** o título — o capítulo 2 de outro volume no mesmo destino tem o mesmo
    número e outro título, e antes recebia as seções deste. A âncora coincidindo também vale no
    lugar do título: é o capítulo que a pessoa renomeou no editor depois de aprovar.

    O bloco de exercícios sem número só pela âncora: "Exercícios" se repete em todo capítulo, e o
    título fundia o segundo bloco no primeiro. Os outros sem número, pelo título.
  */
  const sameHeading = (item: ScanItem, node: ExistingNode): boolean => {
    if (item.number !== null) {
      const sameLabel = node.originalLabel === item.number || node.originalLabel === item.originalLabel;
      return sameLabel && (item.title === null || sameText(node.title, item.title) || sameSpot(item, node.id));
    }
    if (node.kind === "QUESTION_GROUP") return sameSpot(item, node.id);
    return sameText(node.title, item.title);
  };

  const descendants = (item: ScanItem): ScanItem[] => {
    const direct = items.filter((candidate) => candidate.parentKey === item.key);
    return direct.flatMap((child) => [child, ...descendants(child)]);
  };

  /*
    A ordem do livro entre o que já entrou e o que entra agora (#248, CAP-04).

    A aprovação em rodadas é o fluxo normal — aceitar os sugeridos, revisar o resto, aprovar de
    novo —, e o escritor punha todo nó novo no fim dos irmãos e todo trecho no fim do corpo: o
    exercício 3 aprovado depois do 4 ia para depois dele. Aqui o plano anota, pelo `sortOrder` dos
    itens, o vizinho de cada nó novo e os trechos que vêm depois de cada trecho novo; o escritor,
    que conhece os `sortKey`, encaixa.
  */
  const refKey = (ref: NodeRef): string =>
    ref.type === "root" ? "root" : ref.type === "existing" ? `existing:${ref.id}` : `planned:${ref.ref}`;
  const nodeById = new Map(input.existingNodes.map((node) => [node.id, node]));
  const placedNodes = new Map<string, { sortOrder: number; ref: NodeRef }[]>();
  const placedPieces = new Map<string, { sortOrder: number; latex: string }[]>();
  const placeNode = (container: NodeRef, sortOrder: number, ref: NodeRef) => {
    const key = refKey(container);
    placedNodes.set(key, [...(placedNodes.get(key) ?? []), { sortOrder, ref }]);
  };
  const placePiece = (container: NodeRef, sortOrder: number, latex: string) => {
    const key = refKey(container);
    placedPieces.set(key, [...(placedPieces.get(key) ?? []), { sortOrder, latex: latex.trim() }]);
  };
  for (const item of items) {
    const node = item.documentNodeId ? nodeById.get(item.documentNodeId) : undefined;
    if (!node || item.reviewState === "REJECTED") continue;
    if (NODE_KIND[item.kind] || QUESTION_KINDS.has(item.kind)) {
      placeNode(node.parentId ? { type: "existing", id: node.parentId } : { type: "root" }, item.sortOrder, { type: "existing", id: node.id });
    } else if (BODY_KINDS.has(item.kind)) {
      placePiece({ type: "existing", id: node.id }, item.sortOrder, bodyPieceLatex(item));
    }
  }
  /** O texto que emenda no número do título — "1. Chama-se…" —, de onde sai o título dele (D76). */
  const leadPieceOf = (heading: ScanItem): string | null => {
    const lead = items.find(
      (item) =>
        item.parentKey === heading.key &&
        item.kind === "CONTENT" &&
        item.reviewState !== "REJECTED" &&
        typeof item.metadata["leadLabel"] === "string",
    );
    return lead ? contentLatex(lead) : null;
  };
  /*
    A questão e a decisão do divisor sobre ela (ADR 0012).

    O tipo vem do item quando a zona o carimbou (ADR 0009). Um perfil tem um tipo padrão, e isso
    basta enquanto o livro inteiro faz o mesmo tipo de pergunta. O *Fundamentos* não faz: 568
    exercícios discursivos no corpo e ~351 questões de vestibular com alternativas, no mesmo volume.
    O padrão do perfil vira o que sempre deveria ter sido — o que vale quando ninguém disse nada.

    O carimbo só vale para tipo com plugin: sem plugin a questão nasceria sem validação, sem corpo e
    sem gabarito, e a criação a recusa. O padrão do perfil fica no lugar — é o que vale quando
    ninguém disse nada que o produto saiba tratar. E ter alternativas é o plugin quem diz: a lista
    própria daqui discordava da criação (TRUE_FALSE nascia com zero aqui e duas lá).

    Múltipla escolha tem quatro ou cinco alternativas — e o que tem menos é outra coisa.

    A zona diz o tipo do **trecho**, não de cada questão, e a seção de vestibulares mistura
    feitios. Medido no Fundamentos, contando as alternativas que a aprovação achava:

      2 ou 3  →  todas eram discursivas com subitens: "a) Esboce o gráfico… b) Determine…"
      4 ou 5  →  todas eram múltipla escolha: "50 | 51 | 60 | 61", "13,83 °C | 13,86 °C…"
      0 ou 1  →  de soma, com "(16)", "(32)", "(64)"; ou aberta, "Justifique sua escolha"

    Na página, subitem e alternativa são a mesma coisa: letra e parêntese. Quem as separa é a
    quantidade, que é a regra do próprio vestibular brasileiro. E o rebaixamento refaz o LaTeX sem
    alternativas: senão os subitens, já consumidos como opções, sumiriam do enunciado de uma questão
    que não tem onde guardá-las.

    **Só o tipo que veio da zona é rebaixado.** A zona é palpite sobre um trecho; o padrão do perfil
    é afirmação sobre o documento inteiro. O caderno do ENEM é todo de múltipla escolha, e a questão
    dele com as alternativas em imagem não tem texto para contar — rebaixá-la apagaria o que o perfil
    sabe com certeza.

    Depois disso o divisor olha o texto, a resposta que o livro imprime para ela e a resolução: as
    partes a), b)… viram subquestões, a lista a)–e) com resposta de uma letra vira múltipla escolha,
    e o que o divisor não soube resolver entra como sempre entrou, marcado "Com problema". A figura
    do exercício entra na conta, porque "determine x nos casos: a) b)" só tem texto nas figuras.
  */
  const questionPlans = new Map<string, QuestionPlan>();
  // O que a visão leu em cada bloco (quantos itens têm "R."): a trava do "R." num bloco sem respostas olha o conjunto.
  let readings: ReadonlyMap<string, BlockReading> | null = null;
  const blockOf = (item: ScanItem): BlockReading | null =>
    item.parentKey === null ? null : ((readings ??= blockReadings(items)).get(item.parentKey) ?? null);
  const questionPlan = (item: ScanItem): QuestionPlan => {
    const known = questionPlans.get(item.key);
    if (known) return known;

    const children = descendants(item).filter((child) => FOLDED_KINDS.has(child.kind));
    const stamped = item.metadata["questionType"];
    const fromZone = typeof stamped === "string" && isQuestionType(stamped) && pluginFor(stamped) !== null;
    const wanted = fromZone ? stamped : profile.defaultQuestionType;
    const withOptions = optionsOf(wanted) !== null;
    // O livro de itens curtos (Aritmética): a saída da visão passa pelas travas da captura, e a que
    // não passa cede o lugar ao texto do OCR, com o motivo na questão ("Com problema" + `captura-revisar`).
    const capture = guardCapture(item, blockOf(item));
    const source = capture.item;
    // ANPEC (`itemsApart`): cada item foi lido no seu recorte, e a leitura passa pelas mesmas travas da questão.
    const guardedItems = item.metadata["itemsApart"] === 1 ? children.map((child) => (child.kind === "ITEM" ? { child, guard: guardCapture(child, null) } : { child, guard: null })) : null;
    const itemsForLatex = guardedItems === null ? children : guardedItems.map(({ child, guard }) => guard?.item ?? child);
    const itemProblems = (guardedItems ?? []).flatMap(({ child, guard }) => (guard?.problems ?? []).map((problem) => `item ${child.number ?? "?"}): ${problem}`));
    const tentativa = questionLatex(source, itemsForLatex, withOptions);
    const rebaixa = fromZone && withOptions && tentativa.options.length < MIN_ALTERNATIVES;
    const type: QuestionType = rebaixa ? "DISCURSIVE" : wanted;
    // A instrução comum do bloco entra na frente do enunciado, e a resposta do "R." sai dele (livro
    // que traz as duas no próprio item): só quando o perfil as marcou em `metadata`.
    const book = withBookParts(source, rebaixa ? questionLatex(source, itemsForLatex, false) : tentativa);
    const latex: QuestionLatex = book.latex;

    const answerItems = items.filter(
      (candidate) =>
        ANSWER_KINDS.has(candidate.kind) &&
        candidate.metadata["answersTo"] === item.kind &&
        item.number !== null &&
        candidate.number === item.number &&
        candidate.reviewState !== "REJECTED",
    );
    const answerItem = answerItems.length === 1 ? answerItems[0]! : null;
    const answerText = answerItem
      ? answerLatex(
          answerItem,
          items.filter(
            (figure) => figure.parentKey === answerItem.key && figure.kind === "FIGURE" && figure.reviewState !== "REJECTED",
          ),
        )
      : "";

    const figures = items
      .filter((figure) => figure.kind === "FIGURE" && figure.reviewState !== "REJECTED" && effectiveParent(figure)?.key === item.key)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((figure) => ({ key: figure.key, latex: bodyPieceLatex(figure).trim() }))
      .filter((figure) => figure.latex.startsWith("\\begin{figure"));

    const splitInput: SplitInput = {
      type,
      statementLatex: [latex.statementLatex, ...figures.map((figure) => figure.latex)].filter(hasText).join("\n\n"),
      // A resposta de uma questão de alternativas é a letra, e quem a marca é o passo da resposta.
      answerLatex: optionsOf(type) === null ? answerText || book.answerLatex : "",
      solutionLatex: latex.solutionLatex,
      options: latex.options.map((statementLatex) => ({ statementLatex, isCorrect: false })),
      ...(item.metadata["stemOnly"] === 1 ? { freeItems: true } : {}),
    };
    const decided = decideSubquestions(splitInput);
    // ANPEC (ADR 0025): as letras dos ITENS do scan (⓪ a ④ lidos do PDF) dizem onde cada subquestão abre. O pedaço de questão com "c)" e "e)", o "d)" só,
    // o enunciado com lista própria ou com um "a)" perdido não são lista que o divisor reconheça; e a lista que a visão leu com um item a menos ou a mais
    // (duas linhas coladas) não casa com os itens: vai à revisão, e não ganha subquestão com a letra trocada.
    const itemLetters = children.filter((child) => child.kind === "ITEM" && child.reviewState !== "REJECTED").flatMap((child) => letterOfItem(child) ?? []);
    const fromVision = subquestionReadingOf(type) === "free" && source.metadata["visionIsSource"] === 1 && itemLetters.length > 0;
    const partsLetters = decided.kind === "split" ? decided.parts.map((part) => letterOfLabel(part.originalLabel) ?? "?").sort().join("") : "";
    const matchesItems = decided.kind === "split" && partsLetters === [...new Set(itemLetters)].sort().join("");
    const byText: SubquestionDecision =
      fromVision && !matchesItems
        ? (partialItemsSplit(splitInput, itemLetters) ??
          (decided.kind === "split"
            ? { kind: "doubtful", reason: `o enunciado lido tem as subquestões ${partsLetters.split("").join(", ")} e o PDF tem os itens ${[...new Set(itemLetters)].sort().join(", ")}` }
            : // A lista que a visão leu com letra repetida ("b) … b)") não se divide: sem a marca, os itens ficariam calados no enunciado do pai.
              decided.kind === "none"
              ? { kind: "doubtful", reason: `o enunciado lido não se divide e o PDF tem os itens ${[...new Set(itemLetters)].sort().join(", ")}` }
              : decided))
        : decided;
    /*
      O veredito da IA de visão, quando a passada de estrutura já olhou esta lista (ADR 0012).

      A aprovação não chama a rede: o que a IA respondeu veio gravado no item, e vale só para o
      enunciado que ela viu. A regra é a do árbitro — confiança mínima, rótulos que casam com os
      marcadores —, e o que ela não resolve segue `doubtful`, agora com o que a IA disse.
    */
    if (byText.kind === "doubtful") doubtful.push({ itemId: item.id, input: splitInput, decision: byText });
    const verdict = byText.kind === "doubtful" ? verdictOf(item.metadata, splitInput.statementLatex) : null;
    const arbitrated = byText.kind === "doubtful" && verdict !== null ? resolveDoubtful(splitInput, byText, verdict) : null;
    const decision: SubquestionDecision = arbitrated?.decision ?? byText;

    /** O texto sem as figuras: cada uma entra depois, pelo passo dela, e não duas vezes. */
    const bare = (text: string): string => figures.reduce((rest, figure) => without(rest, figure.latex), text);
    const base: PlannedQuestion = { type, ...latex, boundToParent: false, flagged: book.flag, marks: null };

    const figureHome = new Map<string, number | null>();
    const subquestions: PlannedSubquestion[] = [];
    const marks = arbitrated !== null ? arbitrated.marks : marksOfDecision(decision);
    let question: PlannedQuestion = base;
    let correctLetter: string | null = null;

    // O que se divide: o `split`, a lista que virou múltipla escolha e — a regra do dono — o
    // `problem` que tem o que fazer com segurança: o enunciado se divide, e a resposta que não se
    // reparte fica inteira no pai.
    const division =
      decision.kind === "split" || decision.kind === "toMultipleChoice"
        ? decision
        : decision.kind === "problem" && decision.fallback !== null
          ? ({ kind: "split", ...decision.fallback } as const)
          : null;

    if (division === null) {
      if (decision.kind === "problem" || decision.kind === "doubtful") {
        question = { ...base, flagged: decision.kind === "problem" ? decision.reason : `dúvida: ${decision.reason}`, marks };
      }
    } else {
      const parts = division.parts;
      parts.forEach((part, index) => {
        const letter = letterOfLabel(part.originalLabel);
        const matched = letter === null ? null : (children.find((child) => child.kind === "ITEM" && child.reviewState !== "REJECTED" && letterOfItem(child) === letter) ?? null);
        subquestions.push({
          label: part.originalLabel,
          item: matched,
          question: {
            type: "DISCURSIVE",
            statementLatex: bare(part.statementLatex),
            solutionLatex: part.solutionLatex ?? "",
            originalLatex: part.statementLatex,
            options: [],
            boundToParent: part.bound,
            flagged: null,
            marks: null,
          },
        });
        for (const figure of figures) if (part.statementLatex.includes(figure.latex)) figureHome.set(figure.key, index);
      });
      for (const figure of figures) if (!figureHome.has(figure.key)) figureHome.set(figure.key, null);

      const flagged = decision.kind === "problem" ? decision.reason : null;
      if (division.kind === "split") {
        question = { ...base, statementLatex: bare(division.statementLatex), solutionLatex: division.solutionLatex, flagged, marks };
      } else {
        correctLetter = String.fromCharCode(97 + division.options.findIndex((option) => option.isCorrect));
        question = {
          ...base,
          type: "MULTIPLE_CHOICE",
          statementLatex: bare(division.statementLatex),
          solutionLatex: division.solutionLatex,
          options: division.options.map((option) => bare(option.statementLatex)),
          flagged,
          marks,
        };
      }
    }

    // O enunciado vazio (ou só o número) nunca é aprovado calado: vai à revisão, com o motivo.
    const allCapture = [...capture.problems, ...itemProblems];
    const captureProblems = book.emptyStatement
      ? [...allCapture, "o enunciado ficou vazio (só o número do item): o recorte não trouxe o texto, confira"]
      : allCapture;
    if (captureProblems.length > 0) {
      question = {
        ...question,
        flagged: [question.flagged, `captura: ${captureProblems.join("; ")}`].filter((part): part is string => part !== null).join("; "),
        marks: captureMarks(captureProblems, question.marks),
      };
    }

    const built: QuestionPlan = {
      question,
      children,
      decision,
      subquestions,
      figureHome,
      correctLetter,
      bookAnswerLatex: book.answerLatex,
    };
    questionPlans.set(item.key, built);
    return built;
  };
  const subquestionRef = (parentRef: string, index: number): string => `${parentRef}#${index}`;
  /**
   * A figura do exercício que o divisor deu a uma subquestão: o nó dela, criado agora ou numa
   * rodada anterior. `null` quando ela fica no pai — o caso de sempre.
   */
  const figureHome = (figure: ScanItem, container: NodeRef): NodeRef | null => {
    const owner = effectiveParent(figure);
    if (figure.kind !== "FIGURE" || !owner || !QUESTION_KINDS.has(owner.kind) || foreign.has(owner.key)) return null;
    const plan = questionPlan(owner);
    const index = plan.figureHome.get(figure.key);
    const sub = index === undefined || index === null ? undefined : plan.subquestions[index];
    if (index === undefined || index === null || !sub) return null;
    if (container.type === "planned") return { type: "planned", ref: subquestionRef(container.ref, index) };
    if (container.type !== "existing") return null;
    const child = input.existingNodes.find(
      (node) => node.parentId === container.id && node.kind === "QUESTION" && node.originalLabel === sub.label,
    );
    return child ? { type: "existing", id: child.id } : null;
  };
  /*
    A resposta vai à questão do mesmo número, entre os itens do tipo que a zona diz (D77).

    Só a questão desta execução, e que já tem nó — aprovada agora ou numa rodada anterior. A que
    a varredura achou já no acervo é de outra importação: escrever nela é o que apagar esta
    importação não desfaria.
  */
  const answerStep = (
    item: ScanItem,
    figures: readonly ScanItem[],
  ): Extract<ApprovalStep, { type: "setAnswer" }> | { readonly reason: string } => {
    const kind = item.metadata["answersTo"];
    const what = kind === "QUESTION" ? "questão" : "exercício";
    const targets = items.filter(
      (candidate) => candidate.kind === kind && candidate.number === item.number && candidate.reviewState !== "REJECTED",
    );
    if (targets.length === 0) return { reason: `não há ${what} ${item.number} nesta varredura` };
    if (targets.length > 1) return { reason: `há ${targets.length} itens ${what} ${item.number} nesta varredura` };
    const target = resolved.get(targets[0]!.key);
    if (!target || target.type === "root") return { reason: `o ${what} ${item.number} ainda não foi aprovado` };
    if (foreign.has(targets[0]!.key)) return { reason: `o ${what} ${item.number} é de outra importação` };

    // A lista a)–e) cuja resposta é uma letra virou múltipla escolha: a letra marca a alternativa,
    // mesmo quando o livro a trazia como exercício discursivo.
    const targetPlan = QUESTION_KINDS.has(targets[0]!.kind) ? questionPlan(targets[0]!) : null;
    const correctLetter = targetPlan?.correctLetter ?? (kind === "QUESTION" ? answerLetter(item) : null);
    const split = targetPlan?.decision.kind === "split" ? targetPlan.decision : null;
    const parts = (split?.parts ?? []).flatMap((part) =>
      hasText(part.answerLatex ?? "") ? [{ label: part.originalLabel, answerLatex: part.answerLatex ?? "" }] : [],
    );
    return {
      type: "setAnswer",
      itemIds: [item.id, ...figures.map((figure) => figure.id)],
      target,
      answerLatex: correctLetter === null ? answerLatex(item, figures) : "",
      correctLetter,
      parts,
      parentAnswerLatex: parts.length > 0 ? (split?.answerLatex ?? "") : "",
      anchors: item.regions.map((region) => ({ ...region, role: "ANSWER" as AnchorRole })),
      sourceText: item.text,
      cropAssetIds: figures.flatMap((figure) =>
        typeof figure.metadata["figureAsset"] === "string" ? [figure.metadata["figureAsset"]] : [],
      ),
    };
  };
  /** O irmão já posto que precede o item no livro, e o que o segue. */
  const neighbors = (container: NodeRef, sortOrder: number) => {
    const siblings = placedNodes.get(refKey(container)) ?? [];
    const before = siblings.filter((s) => s.sortOrder < sortOrder).sort((a, b) => b.sortOrder - a.sortOrder)[0];
    const after = siblings.filter((s) => s.sortOrder > sortOrder).sort((a, b) => a.sortOrder - b.sortOrder)[0];
    return { placeAfter: before?.ref ?? null, placeBefore: after?.ref ?? null };
  };
  const following = (container: NodeRef, sortOrder: number): string[] =>
    (placedPieces.get(refKey(container)) ?? [])
      .filter((piece) => piece.sortOrder > sortOrder)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((piece) => piece.latex);

  /*
    O pai antes do filho, e no resto a ordem do livro (#248, CAP-16).

    Reparentear na revisão só troca o pai: a figura do alto da página posta sob a seção que começa
    logo abaixo tem `sortOrder` menor que o da seção. Percorrendo só pelo `sortOrder`, ela chegava
    antes do pai e era pulada com "o item acima dele ainda não foi aprovado" — falso.
  */
  const order: ScanItem[] = [];
  const queued = new Set<string>();
  const enqueue = (item: ScanItem) => {
    if (queued.has(item.key)) return;
    queued.add(item.key);
    const parent = effectiveParent(item);
    if (parent) enqueue(parent);
    order.push(item);
  };
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) enqueue(item);

  /** As figuras que vão com a resposta, e não ao corpo de alguém. */
  const answered = new Set<string>();
  /** Os itens que acharam o próprio nó em outra importação (`alreadyInCollection`). */
  const foreign = new Set<string>();

  for (const item of order) {
    if (!eligible(item) || FOLDED_KINDS.has(item.kind) || answered.has(item.key)) continue;

    if (ANSWER_KINDS.has(item.kind)) {
      const figures = items.filter(
        (child) => child.parentKey === item.key && child.kind === "FIGURE" && child.reviewState !== "REJECTED",
      );
      figures.forEach((figure) => answered.add(figure.key));
      const outcome = answerStep(item, figures);
      if ("reason" in outcome) skipped.push({ itemId: item.id, reason: outcome.reason });
      else steps.push(outcome);
      continue;
    }

    const container = containerFor(item);
    if (container === null) {
      const parent = effectiveParent(item);
      if (parent && blockedByTrash.has(parent.key)) {
        // O neto também fica de fora pelo mesmo motivo, e não por "ainda não foi aprovado".
        blockedByTrash.add(item.key);
        skipped.push({ itemId: item.id, reason: "o item acima dele foi excluído no editor" });
      } else {
        skipped.push({ itemId: item.id, reason: "o item acima dele ainda não foi aprovado" });
      }
      continue;
    }

    const nodeKind = NODE_KIND[item.kind];

    if (nodeKind) {
      const parentId = container.type === "existing" ? container.id : container.type === "root" ? null : undefined;
      const reuse =
        parentId === undefined
          ? undefined
          : input.existingNodes.find(
              (node) => node.parentId === parentId && node.kind === nodeKind && sameHeading(item, node),
            );
      if (reuse) {
        steps.push({ type: "reuseNode", itemIds: [item.id], nodeId: reuse.id });
        resolved.set(item.key, { type: "existing", id: reuse.id });
        placeNode(container, item.sortOrder, { type: "existing", id: reuse.id });
      } else {
        steps.push({
          type: "createNode",
          ref: item.id,
          itemIds: [item.id],
          parent: container,
          kind: nodeKind,
          // O exemplo não traz título do livro: o dele é o começo do próprio texto (D56).
          title: item.kind === "EXAMPLE" ? exampleTitle(item) : headingTitle(item, leadPieceOf(item)),
          // "Exercícios" como rótulo e como título diria a mesma coisa duas vezes na árvore.
          originalLabel: item.number ?? (sameText(item.originalLabel, item.title) ? null : item.originalLabel),
          anchors: item.regions,
          sourceText: item.text,
          question: null,
          body: item.kind === "EXAMPLE" ? exampleBody(item) : null,
          ...neighbors(container, item.sortOrder),
        });
        resolved.set(item.key, { type: "planned", ref: item.id });
        placeNode(container, item.sortOrder, { type: "planned", ref: item.id });
      }
      continue;
    }

    const duplicate = duplicateOf(item);
    if (duplicate) {
      steps.push({ type: "alreadyInCollection", itemIds: [item.id], nodeId: duplicate });
      resolved.set(item.key, { type: "existing", id: duplicate });
      foreign.add(item.key);
      // A questão que já está no acervo também é vizinha; o escritor confere se ela mora neste pai.
      if (QUESTION_KINDS.has(item.kind)) placeNode(container, item.sortOrder, { type: "existing", id: duplicate });
      continue;
    }

    if (QUESTION_KINDS.has(item.kind)) {
      const plan = questionPlan(item);
      const { children, question } = plan;
      if (plan.decision.kind === "problem" || plan.decision.kind === "doubtful") {
        flagged.push({ itemId: item.id, decision: plan.decision.kind, reason: plan.decision.reason });
      }
      steps.push({
        type: "createNode",
        ref: item.id,
        itemIds: [item.id, ...children.filter((child) => child.reviewState !== "REJECTED").map((child) => child.id)],
        parent: container,
        kind: "QUESTION",
        title: null,
        originalLabel: item.number ?? item.originalLabel,
        anchors: item.regions,
        sourceText: item.text,
        question,
        body: null,
        ...neighbors(container, item.sortOrder),
      });
      resolved.set(item.key, { type: "planned", ref: item.id });
      placeNode(container, item.sortOrder, { type: "planned", ref: item.id });
      plannedQuestions.add(item.id);

      // As subquestões, filhas do nó que acaba de nascer, na ordem da letra. A âncora é a do ITEM da
      // letra quando o scan achou um; senão a filha herda a visão do pai.
      plan.subquestions.forEach((sub, index) => {
        const ref = subquestionRef(item.id, index);
        steps.push({
          type: "createNode",
          ref,
          itemIds: [],
          parent: { type: "planned", ref: item.id },
          kind: "QUESTION",
          title: null,
          originalLabel: sub.label,
          anchors: sub.item?.regions ?? item.regions,
          sourceText: sub.item?.text ?? item.text,
          question: sub.question,
          body: null,
          placeAfter: null,
          placeBefore: null,
        });
        plannedQuestions.add(ref);
      });

      // A resposta do "R." do próprio item: a mesma escrita da resposta das páginas de respostas.
      if (plan.bookAnswerLatex !== "") {
        const split = plan.decision.kind === "split" ? plan.decision : null;
        const parts = (split?.parts ?? []).flatMap((part) =>
          hasText(part.answerLatex ?? "") ? [{ label: part.originalLabel, answerLatex: part.answerLatex ?? "" }] : [],
        );
        steps.push({
          type: "setAnswer",
          itemIds: [],
          target: { type: "planned", ref: item.id },
          answerLatex: plan.bookAnswerLatex,
          correctLetter: null,
          parts,
          parentAnswerLatex: parts.length > 0 ? (split?.answerLatex ?? "") : "",
          anchors: [],
          sourceText: item.text,
          cropAssetIds: [],
        });
      }
      continue;
    }

    if (BODY_KINDS.has(item.kind)) {
      if (container.type === "root") {
        skipped.push({ itemId: item.id, reason: "texto fora de qualquer seção: escolha um destino" });
        continue;
      }
      const latex = bodyPieceLatex(item);
      const common = {
        itemIds: [item.id],
        latex,
        cropAssetId: item.kind === "FIGURE" ? (typeof item.metadata["figureAsset"] === "string" ? item.metadata["figureAsset"] : null) : null,
        anchors: item.regions.map((region) => ({
          ...region,
          role: (item.kind === "FIGURE" ? "ILLUSTRATION" : "CONTINUATION") as AnchorRole,
        })),
        sourceText: item.text,
      };
      if (isQuestionNode(container)) {
        // Dentro de uma questão, o texto vai ao enunciado dela (#246) — ou ao da filha da letra,
        // quando o divisor repartiu as figuras entre as subquestões.
        const home = figureHome(item, container);
        steps.push({
          type: "appendStatement",
          ...common,
          target: home ?? container,
          followedBy: home ? [] : following(container, item.sortOrder),
          assetsTo: home ? container : null,
        });
      } else {
        // Nos outros nós, ao corpo.
        steps.push({ type: "appendBody", ...common, target: container, followedBy: following(container, item.sortOrder) });
      }
      resolved.set(item.key, container);
      placePiece(container, item.sortOrder, latex);
      continue;
    }

    skipped.push({ itemId: item.id, reason: `o tipo ${item.kind} não tem lugar no acervo` });
  }

  return { steps, skipped, flagged, doubtful };
}

/**
 * As questões que o divisor não decidiu pelo texto, como a aprovação as veria se tudo fosse aceito.
 *
 * É a lista que a passada de estrutura leva à IA de visão: o enunciado é o que a aprovação montaria
 * (com o LaTeX do reconhecimento, as figuras e a resposta do livro), porque o veredito só vale para
 * o enunciado que a IA viu. Só o que foi rejeitado ou já está no acervo fica de fora.
 */
export function doubtfulQuestions(input: {
  readonly items: readonly ScanItem[];
  readonly profile: ApprovalProfile;
}): readonly (DoubtfulQuestion & { readonly item: ScanItem })[] {
  const considered = input.items.map((item) =>
    item.reviewState === "REJECTED" || item.documentNodeId ? item : { ...item, reviewState: "APPROVED" as const },
  );
  const byId = new Map(input.items.map((item) => [item.id, item]));
  return planApproval({
    items: considered,
    profile: input.profile,
    destinationId: null,
    includeSuggested: true,
    existingNodes: [],
    existingAnchors: [],
  }).doubtful.flatMap((entry) => {
    const item = byId.get(entry.itemId);
    return item ? [{ ...entry, item }] : [];
  });
}

