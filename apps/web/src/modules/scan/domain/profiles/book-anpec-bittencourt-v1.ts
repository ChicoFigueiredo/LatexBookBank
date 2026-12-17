import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { DocLine } from "../document";
import type { PageModel } from "../page";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import type { ProposedRegion, ScanKind } from "../proposal";
import { inkFigureGraphics } from "../ink-figures";
import { buildProposal } from "../structure";
import { letterIndex } from "../text";
import { lettersOutOfMath } from "./anpec-marcadores";
import { dehyphenate, flowText } from "./estat-kit-morgado-ross";
import { restampKeys } from "./estatistica-keys";
import { pageTools } from "./estatistica-kit";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-anpec-bittencourt-v1` e `book-anpec-bittencourt-respostas-v1` — *MacroEconomia: Provas da ANPEC resolvidas e comentadas, 1997 a 2006*
 * (Almir Bittencourt, Flávio Ataliba e Daniel Suliano, CAE/LCR, 2006), PDF **escaneado** (326 páginas, 431 x 596 pt) com camada de OCR do
 * ABBYY FineReader.
 *
 * O livro é organizado por **assunto**, e não por ano: cinco capítulos (Contabilidade Nacional, Moedas e Bancos, Análise de Determinação da
 * Renda, Flutuações Econômicas e Inflação, Crescimento Econômico), e em cada um as questões de Macroeconomia de todas as provas, do exame mais
 * novo ao mais antigo. Cada prova abre com "ANPEC <ano>" (Trebuchet bold 12), e cada questão com "QUESTÃO NN" (o número é o da prova). O enunciado
 * traz os itens "(0)" a "(4)"; **depois de cada item** vem o veredito sozinho numa linha ("VERDADEIRO." ou "FALSO.", às vezes "ANULADA.") e o comentário
 * dele, que termina em "Referências: …". A questão que a ANPEC divide por assunto sai em pedaços, um por capítulo, e cada pedaço traz só os itens dele.
 *
 * Duas varreduras da mesma publicação, como a série Elsevier (ADR 0025):
 *
 * - `book-anpec-bittencourt-v1` lê o capítulo, a prova do ano (`<ano>.<capítulo>`), a questão, os itens (cada um é subquestão livre) e as figuras do
 *   enunciado. O veredito e o comentário ficam de fora.
 * - `book-anpec-bittencourt-respostas-v1` lê o veredito e o comentário de **cada item** e os grava como a **Resolução** da subquestão (a Resposta vem só
 *   do gabarito oficial): um `ANSWER` por item, com `metadata.answerLetter` (a letra da subquestão). As figuras do comentário vão com ele.
 *
 * A camada de OCR acerta as palavras e erra a conta: o item e o comentário cuja camada tem sinal de matemática (`mathSignals`) vão à visão, que lê só o
 * recorte; o resto fica com o texto da camada. O gráfico (IS-LM, oferta e demanda) é figura recortada da tinta da página (`inkFigureGraphics`).
 *
 * O gabarito do fim do livro (p. 325) fica de fora: a Resposta vem do gabarito oficial das provas.
 */

const TEXT_LABEL = "Texto principal";
const BACK_LABEL = "Referências e gabarito";
const FRONT_LABEL = "Capa e apresentação";

const CHAPTERS: readonly { readonly number: string; readonly test: RegExp }[] = [
  { number: "1", test: /^Contabilidade Nacional/i },
  { number: "2", test: /^Moedas e Bancos/i },
  { number: "3", test: /^An[aá]lise de Determina/i },
  { number: "4", test: /^Flutua[çc][õo]es Econ/i },
  { number: "5", test: /^Crescimento Econ/i },
];

const norm = (text: string): string => text.replace(/\s+/g, " ").trim();

const chapterOpening = (line: Pick<DocLine, "size" | "text" | "pageNumber">, peek: (offset: number) => Pick<DocLine, "size" | "text" | "pageNumber"> | undefined) => {
  if (line.size < 24) return null;
  const text = norm(line.text);
  const chapter = CHAPTERS.find((entry) => entry.test.test(text));
  if (!chapter) return null;
  const next = peek(1);
  const second = next && next.size >= 24 && next.size <= 28 && next.pageNumber === line.pageNumber ? norm(next.text) : null;
  return { number: chapter.number, title: second === null ? text : `${text} ${second}`, extraLines: second === null ? 0 : 1 };
};

const REFERENCES_PAGE = /^Refer[êe]ncias Bibliogr[áa]ficas$/;

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) => page.lines.some((line) => chapterOpening(line, () => undefined) !== null));
  if (opening && opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opening) zones.push({ label: TEXT_LABEL, from: opening.pageNumber });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber && page.lines.some((line) => line.size >= 11 && REFERENCES_PAGE.test(norm(line.text))));
  if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  return zones;
}

/** O cabeçalho corrido (no alto) e o rodapé com o número da página e o título ("22 • Macroeconomia") não são texto do livro. */
/** "22 • Macroeconomia" (páginas pares) e "Macroeconomia • 89" (ímpares); o OCR separa os dígitos ("8 9") e troca o marcador. */
const FOOTER = /^(?:(?:\d\s?){1,3}\s*[^\p{L}\d\s]{1,2}\s*Macroeconomia|Macroeconomia\s*[^\p{L}\d\s]{1,2}\s*(?:\d\s?){1,3})$/iu;
const HEADER_BASELINE = 46;
const FOOTER_BASELINE = 565;
export function withoutFurniture(pages: readonly PageModel[]): readonly PageModel[] {
  return pages.map((page) => {
    const lines = page.lines.filter((line) => {
      const baseline = Math.max(...line.spans.map((span) => span.baseline));
      return !(baseline < HEADER_BASELINE || baseline >= FOOTER_BASELINE * (page.height / 596) || FOOTER.test(norm(line.text)));
    });
    return lines.length === page.lines.length ? page : { ...page, lines: lines.map((line, index) => ({ ...line, id: `p${page.pageNumber}-l${index}` })) };
  });
}

const EXAM = /^ANPEC\s*(\d{4})$/;
/** "QUESTÃO 12", como o OCR a lê: com espaço entre as letras ("Q U EST Ã O 12") e o Ã trocado. */
const QUESTION_LINE = /^Q\s*U\s*E\s*S\s*T\s*[ÃÂÀA]\s*[O0Q]\s*(\d{1,2})$/i;
const QUESTION = { exec: (text: string) => QUESTION_LINE.exec(norm(text)), test: (text: string) => QUESTION_LINE.test(norm(text)) };
/** O item "(k)": a camada às vezes troca o parêntese por chave ("{3}", "(1}"). */
const ITEM_MARK = /^[({[]\s*([0-4])\s*[)}\]]\s*(.*)$/;
/** O veredito sozinho na linha: "VERDADEIRO.", "FALSO,", "ANULADA.", com o resto de tinta do OCR em volta ("- FALSO."). */
const VERDICT = /^[^\p{L}]{0,3}(?:VERDADEIR[OA]|FALS[OAQ]|ANULAD[OA])[^\p{L}]{0,4}$/iu;
/** O enunciado do item abre com palavra ("(3) 0 superávit": o OCR lê o artigo "O" como zero); a conta do comentário ("(4) = (1) + (2)") não. */
const STATEMENT_START = /^(?:\p{L}|[0O]\s+\p{L})/u;
const SOLUTION = /^(?:Solu[çc][ãa]o|Resolu[çc][ãa]o|Soiu[çc][ãa]o)(?:\s*\d)?\.?$/i;
const LETTERS = ["a", "b", "c", "d", "e"] as const;

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "";

const match = (kind: ScanKind, label: string | null, number: string | null, title: string | null, extent: AnchorMatch["extent"], evidence: string, lines = 1): AnchorMatch => ({
  kind,
  label,
  number,
  title,
  extent,
  lines,
  confidence: { pattern: 0.94, typography: 0.9 },
  evidence: [evidence],
});

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = norm(line.text);

  const opening = chapterOpening(line, context.peek);
  if (opening) return match("CHAPTER", `Capítulo ${opening.number}`, opening.number, opening.title, "heading", "abertura de capítulo: o título em corpo grande", 1 + opening.extraLines);

  const exam = EXAM.exec(text);
  if (exam && line.size >= 11) return match("EXERCISE_GROUP", `${exam[1]}.${chapterOf(context)}`, null, `ANPEC ${exam[1]}`, "heading", "título \"ANPEC <ano>\" em Trebuchet bold 12");

  const question = QUESTION.exec(text);
  if (question && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    return { ...match("QUESTION", `Questão ${Number.parseInt(question[1]!, 10)}`, String(Number.parseInt(question[1]!, 10)), null, "until-boundary", "\"QUESTÃO NN\" dentro da prova"), confidence: { pattern: 0.95, typography: 0.92, layout: 0.9 } };
  }

  const last = context.open.at(-1)?.kind;
  if (VERDICT.test(text) && text.length <= 24 && last === "ITEM") {
    return match("NOTE", null, null, "Resolução", "until-boundary", "veredito do item (\"VERDADEIRO.\" ou \"FALSO.\") sozinho numa linha: abre o comentário");
  }

  // A questão numérica (sem itens): o enunciado vai até "Solução" (ou "Solução 1", com a "Solução 2" dentro do mesmo comentário).
  if (SOLUTION.test(text) && last === "QUESTION") {
    return match("NOTE", null, null, "Resolução", "until-boundary", "\"Solução\" da questão numérica: abre o comentário");
  }

  const item = ITEM_MARK.exec(text);
  if (item && (last === "QUESTION" || last === "ITEM" || last === "NOTE") && STATEMENT_START.test(item[2]!) && text.length >= 20) {
    const digit = Number.parseInt(item[1]!, 10);
    const previous = context.lastSibling("ITEM");
    const expected = last === "QUESTION" || previous === null ? 0 : letterIndex(previous.number ?? "a") + 1;
    // O pedaço da questão que o capítulo traz abre no item que cabe ao assunto, e os itens crescem sem ser consecutivos; dentro do comentário só vale o seguinte.
    const opens = last === "NOTE" ? digit === expected : digit >= expected;
    if (opens) {
      const letter = LETTERS[digit]!;
      return { kind: "ITEM", label: `${letter})`, number: letter, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`item "(${digit})" do enunciado`] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE"],
  QUESTION: ["ITEM", "FIGURE", "NOTE"],
  ITEM: ["FIGURE"],
  NOTE: ["FIGURE"],
};

const ITEM_NUMBER = /^\s*[({[]\s*([0-4])\s*[)}\]]\s*/;

const letterLine = (line: DocLine, letter: string): DocLine => ({
  ...line,
  text: line.text.replace(ITEM_NUMBER, `${letter}) `),
  spans: ((first) => line.spans.map((span, index) => (index === first ? { ...span, text: span.text.replace(ITEM_NUMBER, `${letter}) `) } : span)))(Math.max(0, line.spans.findIndex((span) => ITEM_NUMBER.test(span.text)))),
});

/** O enunciado sem a linha "QUESTÃO NN": o rótulo vai em `originalLabel`, não no texto. */
function withoutHeading(lines: readonly DocLine[]): readonly DocLine[] {
  const [head, ...rest] = lines;
  return head !== undefined && QUESTION.test(norm(head.text)) ? rest : lines;
}

/**
 * O recorte de um conjunto de linhas: um retângulo por trecho contínuo (o comentário que vem entre dois itens fica de fora), em ordem. Cada
 * retângulo é lido à parte pela visão e as leituras se juntam.
 */
function blocksOf(lines: readonly DocLine[], tools: ReturnType<typeof pageTools>): ProposedRegion[] {
  const runs: DocLine[][] = [];
  for (const line of lines) {
    const last = runs.at(-1);
    const before = last?.at(-1);
    if (last !== undefined && before !== undefined && before.pageNumber === line.pageNumber && line.order === before.order + 1) last.push(line);
    else runs.push([line]);
  }
  return runs.map((run, index) => {
    const rect = {
      x0: Math.min(...run.map((l) => l.x0)) - 3,
      x1: Math.max(...run.map((l) => l.x1)) + 3,
      y0: Math.min(...run.map((l) => l.y0)) - 2,
      y1: Math.max(...run.map((l) => l.y1)) + 2,
    };
    return { pageNumber: run[0]!.pageNumber, box: toNormalizedBox(rect, tools.size(run[0]!.pageNumber)), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) };
  });
}

/** O texto da camada sem a quebra da diagramação. */
const flowOf = (lines: readonly DocLine[]): string => flowText(dehyphenate(lines.map((line) => line.text).join("\n")));

const MIN_FIGURE_HEIGHT = 50;

/**
 * Os sinais de conta no texto da camada (o resto é prosa, que o OCR lê bem): o `mathSignals` do Ross e do Morgado tomava por matemática a chave e o colchete das
 * referências ("{páginas 39 e 40)"), a letra solta e o número colado à letra, e levava à visão metade dos comentários. Aqui vale o que uma frase em português não tem:
 * igualdade e relação, operador, letra grega, expoente e índice, e a soma ou diferença de duas variáveis ("C + I"). A linha "Referências: …" não conta.
 */
export function macroSignals(text: string): readonly string[] {
  const plain = text
    .normalize("NFC")
    .replace(/Refer[êe]ncias:.*$/gim, " ")
    .replace(/[({\[]\s*p[áa]ginas?[^)}\]]*[)}\]]/gi, " ")
    .replace(/\b\d{3,4}\s*[-–]\s*\d{2,4}\b/g, " ");
  const signals: string[] = [];
  if (/[=<>≤≥≠≈±×÷√∑∏∫∂∆Δ→⇒←↔∞∈]/u.test(plain)) signals.push("relação");
  if (/[αβγδεζηθκλμνξπρστυφχψωΓΘΛΞΠΣΦΨΩ]/u.test(plain)) signals.push("símbolo");
  if (/(?<![\p{L}\d])[A-Za-z]\s?[_^]\s?\{?[\w]/u.test(plain)) signals.push("índice");
  if (/(?<![\p{L}\d])[A-Z][a-z]?\s*[+\-−–—*/]\s*[A-Z\d(]/u.test(plain) || /\d\s*[+*/]\s*[\d(A-Za-z]/.test(plain)) signals.push("conta");
  return signals;
}

/**
 * O texto da camada com sinal de matemática vai à visão (o recorte leva o enunciado e os itens, sem os comentários); o de prosa fica como a camada o leu.
 * `visionIsSource`: a conta do livro é imagem de OCR, que a camada estraga; o que a visão traz a mais é a conta, e não invenção.
 */
function withVision(draft: DraftItem, lines: readonly DocLine[], tools: ReturnType<typeof pageTools>, paragraphs: boolean): DraftItem {
  const text = paragraphs ? lines.map((line) => line.text.trim()).join("\n") : flowOf(lines);
  const signals = macroSignals(flowOf(lines).replace(/(^|\s)[a-e]\)\s*/g, "$1"));
  const needsMath = signals.length > 0;
  return {
    ...draft,
    lines,
    regions: blocksOf(lines, tools),
    pageNumber: lines[0]?.pageNumber ?? draft.pageNumber,
    text,
    needsMath,
    latex: needsMath ? null : paragraphs ? lettersOutOfMath(lines.map((line) => escapeLatexText(flowText(line.text))).join("\n")) : escapeLatexText(text),
    evidence: needsMath ? [...draft.evidence, `visão: a camada de OCR tem sinal de matemática (${signals.join(", ")})`] : draft.evidence,
    metadata: { ...draft.metadata, visionIsSource: 1, numberless: 1, ...(needsMath ? { captureNeedsVision: 1, visionReasons: [...signals] } : {}) },
  };
}

function refineWith(keepNotes: boolean) {
  return function refine(drafts: readonly DraftItem[], context: { readonly pages: readonly PageModel[] }): readonly DraftItem[] {
    const tools = pageTools(context.pages);
    const noteKeys = new Set(drafts.filter((draft) => draft.kind === "NOTE").map((draft) => draft.key));
    const noteOrders = new Set(drafts.filter((draft) => draft.kind === "NOTE").flatMap((draft) => draft.lines.map((line) => line.order)));
    // O veredito e o comentário (e as figuras dele) não entram na varredura das questões.
    // A página de abertura do capítulo tem o fundo pontilhado: a tinta o lê como desenho, mas não é figura.
    const openers = new Set(drafts.filter((draft) => draft.kind === "CHAPTER").map((draft) => draft.key));
    // E o sublinhado a lápis do dono do exemplar (um traço de 17 a 28 pt de altura) que a tinta toma por desenho: o gráfico mede mais de 70 pt.
    const sketch = (draft: DraftItem): boolean => draft.regions.every((region) => region.box.height * tools.size(region.pageNumber).height < MIN_FIGURE_HEIGHT);
    const real = drafts.filter((draft) => !(draft.kind === "FIGURE" && ((draft.parentKey !== null && openers.has(draft.parentKey)) || sketch(draft))));
    // Gráfico só existe no comentário (IS-LM, oferta e demanda): a varredura das questões não o leva, a dos comentários sim.
    const kept = keepNotes ? real : real.filter((draft) => draft.kind !== "NOTE" && draft.kind !== "FIGURE" && !(draft.parentKey !== null && noteKeys.has(draft.parentKey)));

    const itemStarts = new Map<number, string>();
    for (const draft of drafts) if (draft.kind === "ITEM" && draft.number !== null && draft.lines[0] !== undefined) itemStarts.set(draft.lines[0].order, draft.number);

    // A letra de cada comentário: a do último item que vem antes dele na ordem do documento (o percurso o põe na questão).
    const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
    let letter: string | null = null;
    const noteLetter = new Map<string, string | null>();
    for (const draft of drafts) {
      if (draft.kind === "ITEM") letter = draft.number;
      else if (draft.kind === "QUESTION") letter = null;
      else if (draft.kind === "NOTE") noteLetter.set(draft.key, letter);
    }

    const read = kept.flatMap((draft): DraftItem[] => {
      if (draft.kind === "QUESTION") {
        // O enunciado e os itens (com a letra no lugar do "(k)"), sem o veredito e o comentário que vêm entre eles.
        const lines = withoutHeading(draft.lines.filter((line) => !noteOrders.has(line.order))).map((line) => {
          const itemLetter = itemStarts.get(line.order);
          return itemLetter === undefined ? line : letterLine(line, itemLetter);
        });
        return lines.length === 0 ? [{ ...draft, needsMath: false }] : [withVision(draft, lines, tools, true)];
      }
      if (draft.kind === "ITEM") {
        // O item não vai à visão (a questão que o contém o lê inteiro): fica o texto da camada, com a letra.
        const lines = draft.lines.filter((line) => !noteOrders.has(line.order)).map((line, index) => (index === 0 && draft.number !== null ? letterLine(line, draft.number) : line));
        const text = flowOf(lines);
        return [{ ...draft, lines, regions: lines.length > 0 ? blocksOf(lines, tools) : draft.regions, text, latex: escapeLatexText(text), needsMath: false }];
      }
      if (draft.kind === "NOTE") {
        const reading = withVision(draft, draft.lines, tools, false);
        const parent = draft.parentKey === null ? undefined : byKey.get(draft.parentKey);
        return [{ ...reading, metadata: { ...reading.metadata, ...(noteLetter.get(draft.key) ? { answerLetter: noteLetter.get(draft.key)! } : {}), questionKey: parent?.key ?? "" } }];
      }
      if (draft.kind === "CHAPTER") return [{ ...draft, needsMath: false, title: draft.title ?? norm(draft.text) }];
      if (draft.kind === "EXERCISE_GROUP") return [{ ...draft, needsMath: false }];
      return [draft];
    });

    let chapter = "";
    const groupCode = new Map<string, string>();
    return restampKeys(read, (draft, at) => {
      if (draft.kind === "CHAPTER") {
        chapter = draft.number ?? "";
        return `CHAPTER:${chapter || at.ordinal}`;
      }
      if (draft.kind === "EXERCISE_GROUP") {
        const code = draft.originalLabel ?? `0.${chapter}`;
        groupCode.set(draft.key, code);
        return `GROUP:${code}`;
      }
      if (draft.kind === "QUESTION") {
        const code = (at.parent && groupCode.get(at.parent.key)) ?? `0.${chapter}`;
        return `QUESTION:${code.split(".")[0]}.${draft.number ?? at.ordinal}`;
      }
      if (draft.kind === "ITEM") return `${at.parentKey}.${draft.number ?? at.ordinal}`;
      if (draft.kind === "NOTE") return `NOTE:${at.parentKey}:${at.ordinal}`;
      return `${draft.kind}:${at.parentKey ?? "ROOT"}:${at.ordinal}`;
    });
  };
}

const isHeadingLine = (line: { readonly text: string; readonly size: number }): boolean => {
  const text = norm(line.text);
  return (EXAM.test(text) && line.size >= 11) || QUESTION.test(text) || (line.size >= 24 && CHAPTERS.some((entry) => entry.test.test(text)));
};

const sharedFields = {
  documentKind: "BOOK" as const,
  kinds: ["CHAPTER", "EXERCISE_GROUP", "QUESTION", "ITEM", "NOTE", "FIGURE"] as readonly ScanKind[],
  classifyLine: classify,
  canContain: (parent: ScanKind | null, child: ScanKind) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: isHeadingLine,
  singleColumn: true,
  zones: zonesOf,
  prepare: withoutFurniture,
  // A página é uma imagem só: o gráfico está nos pixels, não em traços do PDF.
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },
};

const walker: CaptureProfile = {
  id: "book-anpec-bittencourt-v1",
  version: 1,
  label: "ANPEC Macroeconomia: provas resolvidas (Bittencourt)",
  description: "",
  ...sharedFields,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  refineDrafts: refineWith(true),
  score: () => ({ score: 0, evidence: "" }),
  buildSemanticPrompt: () => "",
};

export const bookAnpecBittencourtV1: CaptureProfile = {
  ...walker,
  description:
    'MacroEconomia: Provas da ANPEC resolvidas e comentadas, 1997 a 2006 (Bittencourt, Ataliba e Suliano), PDF escaneado com camada de OCR: o capítulo (assunto), a prova do ano ("ANPEC <ano>"), a questão numerada e cada item (0) a (4), que vira subquestão livre. O gráfico é figura recortada; o veredito e o comentário de cada item são lidos pela varredura de respostas.',
  refineDrafts: refineWith(false),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let provas = 0;
    let questoes = 0;
    let vereditos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = norm(line.text);
        if (EXAM.test(text) && line.size >= 11) provas++;
        else if (QUESTION.test(text)) questoes++;
        else if (VERDICT.test(text) && text.length <= 24) vereditos++;
      }
    }
    return {
      score: Math.min(1, (provas * 3 + questoes * 2 + vereditos) / (paginas * 2)),
      evidence: `${provas} "ANPEC <ano>", ${questoes} "QUESTÃO NN" e ${vereditos} vereditos em ${paginas} páginas`,
    };
  },
  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as provas de Macroeconomia da ANPEC com o comentário de cada item, em português: capítulo (CHAPTER), prova do ano "ANPEC <ano>" (EXERCISE_GROUP), "QUESTÃO NN" (QUESTION), item (0) a (4) (ITEM) e o veredito com o comentário (NOTE).'),
};

/** Um `ANSWER` por comentário: a chave leva o grupo "<ano>.<capítulo>", o número da questão e a letra do item. */
function buildAnswers(rawPages: readonly PageModel[]): DraftItem[] {
  const pages = withoutFurniture(rawPages);
  const proposal = buildProposal(pages, walker);
  const byKey = new Map(proposal.items.map((item) => [item.key, item]));
  const answers: DraftItem[] = [];
  for (const item of proposal.items) {
    if (item.kind !== "NOTE") continue;
    const question = item.parentKey === null ? undefined : byKey.get(item.parentKey);
    const group = question?.parentKey === null || question?.parentKey === undefined ? undefined : byKey.get(question.parentKey);
    const groupLabel = group?.originalLabel ?? null;
    const number = question?.number ?? null;
    const letter = typeof item.metadata["answerLetter"] === "string" ? item.metadata["answerLetter"] : null;
    if (groupLabel === null || number === null) continue;
    // A questão com itens tem um comentário por item; a numérica tem um só, na questão.
    const hasItems = [...proposal.items].some((other) => other.kind === "ITEM" && other.parentKey === item.parentKey);
    if (letter === null && hasItems) continue;
    const figureItems = proposal.items.filter((other) => other.kind === "FIGURE" && other.parentKey === item.key);
    const figures = figureItems.length;
    const { reviewState: _state, diagnostic: _diagnostic, ...rest } = item;
    const answerKey = letter === null ? `ANSWER:${groupLabel}:${number}` : `ANSWER:${groupLabel}:${number}:${letter}`;
    answers.push({
      ...rest,
      key: answerKey,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: letter === null ? `Questão ${number}` : `Questão ${number}, item ${letter})`,
      number,
      title: null,
      evidence: [`${group?.title ?? `Prova ${groupLabel}`}, questão ${number}${letter === null ? "" : `, item ${letter})`}`, ...item.evidence],
      metadata: { ...item.metadata, answerGroup: groupLabel, answersTo: "QUESTION", answerField: "solution", ...(letter === null ? {} : { answerLetter: letter }), ...(figures > 0 ? { hasFigure: 1 } : {}) },
      lines: [],
    });
    // O gráfico do comentário (IS-LM, oferta e demanda) vai com ele: filho do `ANSWER`, recortado da página pela varredura.
    figureItems.forEach((figure, index) => {
      const { reviewState: _figureState, diagnostic: _figureDiagnostic, ...figureRest } = figure;
      answers.push({ ...figureRest, key: `FIGURE:${answerKey}:${index + 1}`, parentKey: answerKey, lines: [] });
    });
  }
  // O mesmo item duas vezes na mesma prova do capítulo (o comentário partido em dois): o segundo ganha "#2", e as figuras dele o seguem.
  const seen = new Map<string, number>();
  const renamed = new Map<string, string>();
  return answers.map((answer) => {
    if (answer.kind === "FIGURE") {
      const parent = renamed.get(answer.parentKey ?? "") ?? answer.parentKey;
      return parent === answer.parentKey ? answer : { ...answer, key: answer.key.replace(answer.parentKey ?? "", parent ?? ""), parentKey: parent };
    }
    const n = (seen.get(answer.key) ?? 0) + 1;
    seen.set(answer.key, n);
    if (n === 1) {
      renamed.set(answer.key, answer.key);
      return answer;
    }
    const key = `${answer.key}#${n}`;
    renamed.set(answer.key, key);
    return { ...answer, key };
  });
}

export const bookAnpecBittencourtRespostasV1: CaptureProfile = {
  id: "book-anpec-bittencourt-respostas-v1",
  version: 1,
  label: "ANPEC Macroeconomia: provas resolvidas (Bittencourt) — comentários",
  documentKind: "BOOK",
  description:
    'O veredito e o comentário de cada item das provas da ANPEC de Macroeconomia (Bittencourt): lidos pelo grupo "<ano>.<capítulo>", pelo número da questão e pela letra do item, e gravados, na aprovação, como a Resolução da subquestão já aprovada; a Resposta fica só com o gabarito oficial (ADR 0025). Rode sobre as mesmas páginas do livro.',
  kinds: ["ANSWER", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  pixelGraphics: sharedFields.pixelGraphics,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let vereditos = 0;
    for (const page of sample) for (const line of page.lines) if (VERDICT.test(norm(line.text)) && norm(line.text).length <= 24) vereditos++;
    return { score: Math.min(1, vereditos / (paginas * 2)), evidence: `${vereditos} vereditos em ${paginas} páginas` };
  },
  classifyLine: () => null,
  canContain: (parent, child) => (parent === null && child === "ANSWER") || (parent === "ANSWER" && child === "FIGURE"),
  buildItems: buildAnswers,
  buildSemanticPrompt: (input) => semanticPrompt(input, "O documento são os comentários dos itens das questões de Macroeconomia da ANPEC: cada comentário (ANSWER) leva o ano, o capítulo, o número da questão e a letra do item."),
};
