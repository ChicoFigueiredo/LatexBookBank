import { latexToPlain, modelLatex, withLatexSymbols } from "../approval-latex";
import { captureProblem } from "../capture-guard";
import type { ProposedRegion } from "../proposal";
import { snapshotOf, type MathResult, type ScanItem } from "../scan-item";
import { MIN_RED_PIXELS } from "./box-tiling";
import { readOf, type GroupReading } from "./group-reading";
import { MAX_ITEM_NUMBER, parseTileReading } from "./tile-reading";
import type { NormalizedBox } from "@/shared/geometry/normalized-box";

/**
 * A recaptura **aditiva** de um grupo: do que a visão leu na caixa, só o que o acervo ainda não tem.
 *
 * Nada existente é alterado. O item que a visão leu e o grupo já tem (pelo número) fica como está; o que falta vira
 * um item de proposta (`ScanItem`) de uma execução nova, que a aprovação de sempre (`approveScan`) leva ao acervo —
 * com as mesmas travas, o mesmo "R." separado e o mesmo `captura-revisar` das outras questões. Os itens que o grupo
 * já tem entram na execução como **marcadores** (já aprovados, com o nó), só para a aprovação encaixar o novo entre
 * os vizinhos (`placeAfter`/`placeBefore`).
 */

export interface ExistingQuestion {
  readonly nodeId: string;
  /** O rótulo do nó ("5"). */
  readonly label: string;
  readonly number: number | null;
  readonly statement: string;
  /** A instrução que a captura guardou no item (`metadata.instruction`), se guardou. */
  readonly instruction: string | null;
  /** A captura deu a caixa inteira como um item só ("o OCR não sustentou a numeração"). */
  readonly collapsed: boolean;
  readonly hasResolution: boolean;
  readonly hasAnswer: boolean;
  /** Criada por uma execução da recaptura: não conta para o teto do número (rodar de novo não pode ampliá-lo). */
  readonly recaptured?: boolean;
}

export interface GroupInput {
  readonly label: string;
  readonly groupNodeId: string;
  readonly existing: readonly ExistingQuestion[];
  /** O maior item que o livro de resoluções tem para o exercício (0 sem ele): a régua de "quantos itens deveria ter". */
  readonly solutionTop: number;
}

export interface ReadItem {
  readonly number: number;
  /** O item como a visão o escreveu, com o número na frente. */
  readonly text: string;
  readonly pageNumber: number;
  /** O pedaço em que foi lido: a âncora do item. */
  readonly box: NormalizedBox;
}

export interface GroupReadResult {
  readonly instruction: string;
  readonly items: readonly ReadItem[];
  /** O número lido em dois pedaços, com texto diferente: vale o primeiro, e a divergência é dita. */
  readonly conflicts: readonly number[];
  readonly discarded: readonly string[];
  /** Os números lidos num pedaço sem tinta vermelha que trazia "R.": a visão inventou a resposta, e o pedaço inteiro vale nada. */
  readonly invented: readonly number[];
}

/** Só letras e dígitos: a mesma leitura com espaços ou pontuação diferentes é a mesma. */
const signature = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Os itens que a visão leu em todos os pedaços do grupo, um por número, em ordem. */
export function readItemsOf(reading: GroupReading, solutionTop = 0, existingTop = 0): GroupReadResult {
  // O teto do número: o maior item que o acervo ou o livro de resoluções conhecem, com folga curta; sem nenhum, o limite do leitor.
  const topKnown = Math.max(solutionTop, existingTop);
  const ceiling = Math.min(MAX_ITEM_NUMBER, topKnown > 0 ? topKnown + 5 : 100);
  const byNumber = new Map<number, ReadItem>();
  const conflicts = new Set<number>();
  const discarded: string[] = [];
  const instructions: string[] = [];
  const invented: number[] = [];
  for (const [boxIndex, box] of reading.boxes.entries()) {
    for (const [tileIndex, tile] of box.tiles.entries()) {
      const read = readOf(reading, box.pageNumber, tile.box);
      if (!read) continue;
      const parsed = parseTileReading(read.text);
      discarded.push(...parsed.discarded);
      // A instrução é a do cabeçalho, ou a que abre o primeiro pedaço da caixa (a caixa de uma linha só não tem cabeçalho à parte);
      // a frase sem número que outro pedaço escreveu é invenção da visão.
      // Uma "instrução" longa, ou com "R.", é o texto de itens que a visão leu sem o número: não é a frase do cabeçalho.
      if ((tile.role === "header" || (boxIndex === 0 && tileIndex === 0)) && parsed.instruction !== "" && isInstruction(parsed.instruction)) instructions.push(parsed.instruction);
      // O livro imprime a resposta em vermelho: "R." lido onde não há vermelho é invenção da visão, e o resto do pedaço,
      // que ela preencheu junto, também não é de confiança.
      const answered = parsed.pieces.some((piece) => /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/.test(piece.text));
      if (read.redPixels !== undefined && read.redPixels < MIN_RED_PIXELS && answered) {
        invented.push(...parsed.pieces.map((piece) => piece.number));
        continue;
      }
      // O cabeçalho só dá a instrução: os itens que a visão inventa nele (a frase vira exemplo) não valem.
      for (const piece of tile.role === "header" ? [] : parsed.pieces) {
        if (piece.number > ceiling) {
          discarded.push(piece.text);
          continue;
        }
        // Um item tem uma resposta só: com duas ou mais "R.", a visão juntou vários itens (a caixa de linha curta, a coluna de
        // respostas) num número, e o texto inteiro vale nada.
        if ((piece.text.match(ONE_ANSWER) ?? []).length > 1) {
          discarded.push(piece.text);
          continue;
        }
        const known = byNumber.get(piece.number);
        if (known) {
          if (signature(known.text) !== signature(piece.text)) conflicts.add(piece.number);
          continue;
        }
        byNumber.set(piece.number, { number: piece.number, text: piece.text, pageNumber: box.pageNumber, box: tile.box });
      }
    }
  }
  return {
    instruction: instructions[0] ?? "",
    // O número lido duas vezes com texto diferente não se cria: um dos dois é invenção da visão (ou a caixa tem
    // subitens que recomeçam a contagem), e a leitura não diz qual. Fica dito em `conflicts`, e o item continua faltando.
    items: [...byNumber.values()].filter((item) => !conflicts.has(item.number)).sort((a, b) => a.number - b.number),
    conflicts: [...conflicts].sort((a, b) => a - b),
    discarded,
    invented,
  };
}

export interface GroupPlan {
  readonly label: string;
  readonly groupNodeId: string;
  readonly read: GroupReadResult;
  /** O que o acervo não tem e a visão leu. */
  readonly create: readonly ReadItem[];
  /** Os números da sequência (1 até o maior que se conhece) que continuam sem item, no acervo e na leitura. */
  readonly stillMissing: readonly number[];
  /** A questão que a captura deu como a caixa inteira, e o que a visão leu no lugar dela. */
  readonly collapsed: readonly { readonly existing: ExistingQuestion; readonly proposed: ReadItem | null }[];
  /** O item novo cujo texto já está no enunciado de uma questão existente (a captura juntou os dois). */
  readonly absorbed: readonly { readonly number: number; readonly by: ExistingQuestion }[];
}

const wordsOf = (text: string): string[] =>
  (text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .match(/[a-z]{4,}/g) ?? []).filter((word) => word !== "frac" && word !== "cdot");

/** O texto de `piece` aparece (a maior parte das palavras) dentro de `host`. */
function containedIn(piece: string, host: string): boolean {
  const own = wordsOf(piece);
  if (own.length < 5) return false;
  const bag = new Set(wordsOf(host));
  return own.filter((word) => bag.has(word)).length / own.length >= 0.8;
}

/** Os números da sequência (1 até o maior que o acervo ou o livro de resoluções conhecem) que o grupo não tem. */
export function holesOf(input: GroupInput): number[] {
  const have = new Set(input.existing.flatMap((q) => (q.number === null ? [] : [q.number])));
  const top = Math.max(input.solutionTop, ...have, 0);
  return Array.from({ length: top }, (_, i) => i + 1).filter((n) => !have.has(n));
}

/**
 * O grupo vale a leitura da caixa: a sequência tem buraco, a captura deu a caixa inteira como um item só, ou a caixa
 * continua numa página que a captura não tomou (`continues`).
 */
export const isCandidate = (input: GroupInput, continues: boolean): boolean =>
  continues || holesOf(input).length > 0 || input.existing.some((q) => q.collapsed);

export function planGroup(input: GroupInput, reading: GroupReading): GroupPlan {
  const have = new Set(input.existing.flatMap((q) => (q.number === null ? [] : [q.number])));
  const existingTop = Math.max(0, ...input.existing.flatMap((q) => (q.number === null || q.recaptured ? [] : [q.number])));
  const read = readItemsOf(reading, input.solutionTop, existingTop);
  const create = read.items.filter((item) => !have.has(item.number));
  const taken = new Set([...have, ...create.map((item) => item.number)]);
  const top = Math.max(input.solutionTop, existingTop, ...have, ...create.map((item) => item.number));
  const stillMissing = Array.from({ length: top }, (_, i) => i + 1).filter((n) => !taken.has(n));

  const collapsed = input.existing
    .filter((q) => q.collapsed)
    .map((existing) => ({ existing, proposed: read.items.find((item) => item.number === existing.number) ?? null }));
  const absorbed = create.flatMap((item) => {
    const host = input.existing.find((q) => q.statement !== "" && containedIn(item.text.replace(/^\s*\d+\s*[.)]/, ""), q.statement));
    return host ? [{ number: item.number, by: host }] : [];
  });
  return { label: input.label, groupNodeId: input.groupNodeId, read, create, stillMissing, collapsed, absorbed };
}

// ---------------------------------------------------------------------------------------------
// Dos itens a criar à proposta que a aprovação lê
// ---------------------------------------------------------------------------------------------

export interface RecaptureContext {
  readonly newId: () => string;
  readonly model: string;
  readonly providerId: string;
  /** Quando a visão leu (do cache) é o que vai no `mathResult`; este é só o relógio do que é novo. */
  readonly now: string;
}

/** A frase que abre a caixa é curta e não traz resposta: o que passa disso são itens lidos sem número. */
const MAX_INSTRUCTION = 200;
const isInstruction = (text: string): boolean => text.length <= MAX_INSTRUCTION && !/\bR\.\s*\S/.test(text);

const ONE_ANSWER = /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/g;

/** Por que o item vai à revisão, dito na questão (`captura-revisar`). */
export const RECAPTURE_REVIEW = "recapturado da caixa pela visão: o OCR não leu este item, e a leitura não foi conferida; confira no recorte";

/**
 * O que a visão escreve e o pdflatex recusa sem a trava de captura notar: o cifrão de dinheiro que abre uma fórmula
 * (`$300 ... $`) e o `%` sem escape, que comenta o resto da linha. A leitura com um deles entra como texto.
 */
export function unsafeLatex(text: string): string | null {
  const bare = text.replace(/\\[$%]/g, "").replace(/\$\$/g, "");
  if (bare.includes("%")) return "% sem escape";
  if ((bare.match(/\$/g) ?? []).length % 2 !== 0) return "cifrão sem par";
  // Sem nenhuma fórmula entre cifrões, é texto: a trava de LaTeX embrulharia as letras acentuadas em \text{}.
  if (!bare.includes("$")) return "sem fórmula (texto corrido)";
  if (!bracesBalanced(text)) return "chaves sem par";
  if (!fractionsComplete(text)) return "\\frac sem os dois argumentos";
  return null;
}

/** As chaves abrem e fecham na ordem (as escapadas não contam). */
function bracesBalanced(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (char === "{") depth++;
    else if (char === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

/** Todo `\frac` é seguido de dois grupos entre chaves. */
function fractionsComplete(text: string): boolean {
  const group = (from: number): number => {
    let at = from;
    while (text[at] === " ") at++;
    if (text[at] !== "{") return -1;
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) return i + 1;
    }
    return -1;
  };
  for (const match of text.matchAll(/\\[dt]?frac(?![a-zA-Z])/g)) {
    const first = group(match.index + match[0].length);
    if (first < 0 || group(first) < 0) return false;
  }
  return true;
}

const keyOf = (label: string, number: number): string => `QUESTION:recaptura:${label}:${number}`;

type Metadata = Record<string, string | number | readonly string[]>;

type ItemDraft = Pick<ScanItem, "id" | "key" | "parentKey" | "kind" | "originalLabel" | "number" | "pageNumber" | "regions" | "text" | "metadata" | "reviewState" | "sortOrder" | "documentNodeId"> &
  Partial<Pick<ScanItem, "evidence" | "mathResult">>;

function baseItem(partial: ItemDraft): ScanItem {
  const item = {
    title: null,
    printedPage: null,
    latex: null,
    needsMath: false,
    confidence: 0.6,
    confidenceParts: { pattern: 0.7, layout: 0.5, continuity: 0.8 },
    evidence: [] as readonly string[],
    diagnostic: null,
    mathResult: null,
    ...partial,
  };
  return {
    ...item,
    proposed: snapshotOf(item),
    origin: "SCAN",
    aiDecision: null,
    reviewedText: null,
    reviewedLatex: null,
    approvedAt: null,
  };
}

/**
 * Os itens da execução de recaptura de um grupo: o marcador do grupo, os marcadores das questões que ele já tem e os
 * itens novos — tudo em ordem do número, com `sortOrder` a partir de `startOrder`.
 */
export function recaptureItems(input: GroupInput, plan: GroupPlan, reading: GroupReading, context: RecaptureContext, startOrder: number): ScanItem[] {
  if (plan.create.length === 0) return [];
  const groupKey = `EXERCISE_GROUP:recaptura:${input.label}`;
  const items: ScanItem[] = [];
  let order = startOrder;
  items.push(
    baseItem({
      id: context.newId(),
      key: groupKey,
      parentKey: null,
      kind: "EXERCISE_GROUP",
      originalLabel: `Ejercicio ${input.label}`,
      number: input.label,
      pageNumber: reading.boxes[0]?.pageNumber ?? 1,
      regions: [],
      text: `Ejercicio ${input.label}`,
      metadata: { recaptura: 1 },
      reviewState: "APPROVED",
      sortOrder: order++,
      documentNodeId: input.groupNodeId,
    }),
  );

  const instructionOfSiblings = (() => {
    const counts = new Map<string, number>();
    for (const q of input.existing) if (q.instruction) counts.set(q.instruction, (counts.get(q.instruction) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  })();
  // A frase que a visão leu no cabeçalho vale; sem ela, a que a captura guardou nos irmãos.
  const instruction = plan.read.instruction.length >= 8 ? plan.read.instruction : instructionOfSiblings;

  const hostOf = new Map(plan.absorbed.map((entry) => [entry.number, entry.by.number]));
  const rows: { readonly number: number; readonly existing: ExistingQuestion | null; readonly created: ReadItem | null }[] = [
    ...input.existing.filter((q) => q.number !== null).map((q) => ({ number: q.number!, existing: q, created: null })),
    ...plan.create.map((item) => ({ number: item.number, existing: null, created: item })),
  ].sort((a, b) => a.number - b.number);

  for (const row of rows) {
    if (row.existing) {
      items.push(
        baseItem({
          id: context.newId(),
          key: keyOf(input.label, row.number),
          parentKey: groupKey,
          kind: "QUESTION",
          originalLabel: `${row.number}.`,
          number: String(row.number),
          pageNumber: reading.boxes[0]?.pageNumber ?? 1,
          regions: [],
          text: "",
          metadata: { recaptura: 1, marcador: 1 },
          reviewState: "APPROVED",
          sortOrder: order++,
              documentNodeId: row.existing.nodeId,
        }),
      );
      continue;
    }
    const created = row.created!;
    const region: ProposedRegion = { pageNumber: created.pageNumber, box: created.box, role: "PRIMARY" };
    const ready = withLatexSymbols(modelLatex(created.text)).trim();
    const problem = captureProblem(created.text, "", String(created.number), false, null) ?? unsafeLatex(created.text);
    const usable = problem === null;
    const mathResult: MathResult | null = usable
      ? { latex: created.text, confidence: null, alternatives: [], providerId: context.providerId, model: context.model, durationMs: 0, recognizedAt: context.now }
      : null;
    const answered = (ready.match(ONE_ANSWER) ?? []).length === 1;
    const metadata: Metadata = {
      recaptura: 1,
      captureGuard: 1,
      visionPrompt: "aritmetica-caja",
      captureReview: [RECAPTURE_REVIEW, ...(hostOf.has(created.number) ? [`o texto também está no enunciado da questão ${hostOf.get(created.number)}, que a captura juntou`] : []), ...(problem === null ? [] : [`a leitura não passou na trava (${problem}); entrou como texto`])].join("; "),
      ...(answered ? { answerMark: "R." } : {}),
      ...(instruction !== "" ? { instruction } : {}),
    };
    items.push(
      baseItem({
        id: context.newId(),
        key: keyOf(input.label, created.number),
        parentKey: groupKey,
        kind: "QUESTION",
        originalLabel: `${created.number}.`,
        number: String(created.number),
        pageNumber: created.pageNumber,
        regions: [region],
        // Sem leitura utilizável, a fatia entra como o texto do item (escapado na aprovação): é o que há.
        text: usable ? "" : created.text.split("\n").map(latexToPlain).filter((line) => line !== "").join("\n"),
        evidence: ["item criado pela recaptura da caixa (o OCR não o segmentou)", `lido pela visão no pedaço da página ${created.pageNumber}`],
        metadata,
        reviewState: "APPROVED",
        sortOrder: order++,
          mathResult,
        documentNodeId: null,
      }),
    );
  }
  return items;
}
