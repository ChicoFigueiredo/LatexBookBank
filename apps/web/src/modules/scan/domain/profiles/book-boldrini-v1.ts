import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { measureStyle, relativeSize } from "../typography";
import { bandExercises, stretchRegions, titleOf, withVisionAlways } from "./alglin-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-boldrini-v1` — *Álgebra Linear* (Boldrini, Costa, Figueiredo e Wetzler, 3ª ed., Harper & Row), PDF escaneado SEM
 * camada de texto: o app reconhece o texto (ADR 0014) e a camada serve à estrutura; toda a matemática vem da visão.
 *
 * O livro: o capítulo abre numa página com o número em corpo enorme (um desenho, que o OCR não lê) e o título em
 * maiúsculas; seções "3.5 MATRIZ ADJUNTA – MATRIZ INVERSA"; subseções "3.4.1 Exemplos", "1.3.5 Multiplicação de Matrizes:
 * texto…" (o título em negrito emenda no parágrafo); "Exemplo 1:" em itálico; no fim, "N.k EXERCÍCIOS" (numeração 1., 2., …
 * recomeçando em 1 em cada bloco, com partes a), b)) e "N.m RESPOSTAS", com um bloco "N.m.1 Respostas de N.k" para cada lista.
 *
 * **A chave estável** é o bloco + o número: `QUESTION:<bloco>:<número>` ("QUESTION:1.6:3"; o bloco é a seção "1.6"),
 * `GROUP:<bloco>`, `SECTION:<n.m>`, `SUBSECTION:<n.m.k>`, `CHAPTER:<n>`, `EXAMPLE:<seção ou subseção>:<n>`. A chave não depende
 * da página. A letra da subquestão nasce na aprovação (ADR 0012), do texto que a visão leu. As respostas são
 * `book-boldrini-respostas-v1`; o que vem sob "Respostas" não é capturado aqui.
 *
 * **O número perdido.** O OCR lê o "2." do exercício como "." (ou o perde): o número do exercício fica pendurado à esquerda do
 * texto, e a linha de início de exercício é a que sai à esquerda das seguintes — o perfil o reconhece pela geometria e conta
 * (o anterior mais um).
 */

const SECTION = /^[^\p{L}\d]{0,4}(\d{1,2})\.\s?(\d{1,2})\s+(\p{Lu}[\p{L}\d ,;:–—\-().'’/]{2,90})$/u;
const SUBSECTION = /^[^\p{L}\d]{0,3}(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{1,2})\s+(\p{Lu}.{1,200})$/u;
const EXAMPLE = /^Exemplos?\s*([\dIl]{1,2})?\s*[:.]?\s*(.*)$/u;
const NUMBERED = /^(\d{1,3})\s*[.)]\s*(\S.*)?$/;
const LETTER = /^\(?[a-z]\)/;
const INTRO = /^(Nos|Os|No|Na|As|Em|Para|Seja|Sejam|Considere|Dad[oa]s?)\s/u;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);

const UPPER = (text: string): boolean => {
  const letters = text.replace(/[^\p{L}]/gu, "");
  return letters.length >= 3 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length >= 0.7;
};

/** "1.3.5 Multiplicação de Matrizes: Sejam…" → o título é a parte até os dois-pontos, se ela é curta. */
function runIn(rest: string): { title: string; extent: "heading" | "paragraph" } {
  const colon = rest.indexOf(":");
  if (colon > 0 && colon <= 80 && rest.length > colon + 8) return { title: titleOf(rest.slice(0, colon)), extent: "paragraph" };
  return { title: titleOf(rest), extent: rest.length > 90 ? "paragraph" : "heading" };
}

const ROLE = (title: string): string | null => (/^respostas\b/i.test(stripAccents(title)) ? "respostas" : null);

/** A abertura do capítulo: o título em maiúsculas e em corpo grande, com a seção "N.1" logo abaixo. O número do capítulo é o dela. */
function chapterOpening(context: WalkContext): AnchorMatch | null {
  const { line, style } = context;
  const text = line.text.trim().normalize("NFC");
  if (relativeSize(line, style) < 1.5 || !UPPER(text) || /^\d/.test(text)) return null;
  const title = [text];
  let titleEnds = false;
  // O título pode ter duas linhas, e o parágrafo de abertura vem entre ele e a seção N.1 (até 18 linhas abaixo).
  for (let next = 1; next <= 18; next++) {
    const peeked = context.peek(next);
    if (!peeked || peeked.pageNumber !== line.pageNumber) return null;
    const peekedText = peeked.text.trim().normalize("NFC");
    const first = /^[^\p{L}\d]{0,4}(\d{1,2})\.\s?1\s+\p{Lu}/u.exec(peekedText);
    if (first) {
      const number = String(Number.parseInt(first[1]!, 10));
      return {
        kind: "CHAPTER",
        label: number,
        number,
        title: titleOf(title.join(" ")),
        extent: "heading",
        lines: title.length,
        confidence: { pattern: 0.9, typography: 0.9 },
        evidence: ["título do capítulo em corpo grande, com a seção N.1 logo abaixo"],
      };
    }
    if (!titleEnds && relativeSize(peeked, style) >= 1.3 && UPPER(peekedText)) title.push(peekedText);
    else titleEnds = true;
  }
  return null;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.trim().normalize("NFC");

  const opening = chapterOpening(context);
  if (opening) return opening;

  // Dentro do bloco de exercícios, "4.2.2 Exemplo 3 …" é remissão do enunciado, não subseção: o bloco só fecha na seção seguinte.
  const sub = openOf(context, "EXERCISE_GROUP") && !/^[^\p{L}\d]{0,3}\d{1,2}\.\s?\d{1,2}\.\s?\d{1,2}\s+Respostas\b/iu.test(text) ? null : SUBSECTION.exec(text);
  if (sub) {
    const code = [sub[1], sub[2], sub[3]].map((part) => String(Number.parseInt(part!, 10))).join(".");
    const { title, extent } = runIn(sub[4]!);
    const role = ROLE(title);
    return {
      kind: "SUBSECTION",
      label: code,
      number: code,
      title,
      extent,
      lines: 1,
      confidence: { pattern: 0.9, layout: 0.85 },
      evidence: ["subseção N.M.K"],
      metadata: role === null ? {} : { role },
    };
  }

  const section = SECTION.exec(text);
  if (section && UPPER(section[3]!)) {
    const code = `${Number.parseInt(section[1]!, 10)}.${Number.parseInt(section[2]!, 10)}`;
    const title = titleOf(section[3]!);
    const folded = stripAccents(title).toUpperCase();
    if (/^EXERCICIOS\b/.test(folded)) {
      return { kind: "EXERCISE_GROUP", label: code, number: code, title: "Exercícios", extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, layout: 0.9 }, evidence: ["seção EXERCÍCIOS"] };
    }
    const role = ROLE(title);
    return {
      kind: "SECTION",
      label: code,
      number: code,
      title,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.95, layout: 0.9 },
      evidence: ["seção N.M em maiúsculas"],
      metadata: role === null ? {} : { role },
    };
  }

  const group = openOf(context, "EXERCISE_GROUP");
  if (group) {
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const numbered = NUMBERED.exec(text);
    if (numbered) {
      const number = Number.parseInt(numbered[1]!, 10);
      // O número solto na margem ("10.", sozinho na linha) é um marcador seguro: aceita pular até 25 (o OCR perdeu os do meio).
      const loneMarker = /^\d{1,3}\s*\.$/.test(text) && line.x0 - context.columnLeft < 12;
      if (number === before + 1 || (number > before && number <= before + 3) || (loneMarker && number > before && number <= before + 25)) {
        return {
          kind: "EXERCISE",
          label: `${number}.`,
          number: String(number),
          extent: "until-boundary",
          title: null,
          lines: 1,
          confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, layout: 0.85 },
          evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
        };
      }
    }
    // O número que o OCR comeu: a linha começa com ". Texto" (só o ponto ficou), ou é um parágrafo novo (respiro em cima, maiúscula,
    // não é letra a), b)): conta como o seguinte.
    const above = context.peek(-1);
    const height = Math.max(1, line.y1 - line.y0);
    const spaced = above !== undefined && above.pageNumber === line.pageNumber && line.y0 - above.y1 >= height * 0.7;
    const dotted = /^[.,·]\s*\p{Lu}/u.test(text);
    // Parágrafo novo sem número NÃO conta: "Faça uma crítica…" é continuação do enunciado, e um exercício falso desloca a numeração.
    const paragraph = false && spaced;
    if ((dotted || paragraph) && !NUMBERED.test(text)) {
      const number = before + 1;
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        extent: "until-boundary",
        title: null,
        lines: 1,
        confidence: { pattern: 0.55, continuity: 0.75, layout: 0.8 },
        evidence: [dotted ? "o número não foi lido: só o ponto ficou" : "o número não foi lido: parágrafo novo no bloco de exercícios", `conta como o ${number}`],
        metadata: { numberInferred: 1 },
      };
    }
    // O número que o OCR não leu: a linha sai à esquerda das seguintes (o número pendura), começa em maiúscula e não é letra nem apresentação.
    const lone = /^[^\p{L}\d(]{0,2}\s*(\p{Lu}.*)$/u.exec(text);
    const next = context.peek(1);
    if (lone && !INTRO.test(lone[1]!) && !LETTER.test(text) && next && next.pageNumber === line.pageNumber && next.x0 - line.x0 >= 5 && next.x0 - line.x0 <= 22 && line.x0 <= context.columnLeft + 40) {
      const number = before + 1;
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        extent: "until-boundary",
        title: null,
        lines: 1,
        confidence: { pattern: 0.6, continuity: 0.8, layout: 0.85 },
        evidence: ["o número não foi lido: a linha pendura à esquerda das seguintes", `conta como o ${number}`],
        metadata: { numberInferred: 1 },
      };
    }
    return null;
  }

  const example = EXAMPLE.exec(text);
  if (example && /^Exemplos?\b/u.test(text) && text.length <= 200) {
    const plural = /^Exemplos\b/u.test(text) && example[1] === undefined;
    if (!plural) {
      const previous = context.lastSibling("EXAMPLE");
      const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
      const printed = example[1] === undefined ? null : Number.parseInt(example[1].replace(/[Il]/g, "1"), 10);
      const number = printed !== null && Number.isFinite(printed) ? printed : before + 1;
      return {
        kind: "EXAMPLE",
        label: `Exemplo ${number}`,
        number: String(number),
        title: null,
        extent: "block",
        lines: 1,
        confidence: { pattern: 0.9, layout: 0.85 },
        evidence: ["Exemplo N:"],
      };
    }
  }
  return null;
}

/** A abertura do livro (capa, sumário, prefácio) e o fim (bibliografia e índice) ficam de fora. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const style = measureStyle(pages.flatMap((page) => page.lines));
  // A seção "1.1 INTRODUÇÃO" em maiúsculas (o sumário a lista em caixa mista, com o número da página no fim).
  const first = pages.find((page) =>
    page.lines.some((line) => {
      const match = SECTION.exec(line.text.trim().normalize("NFC"));
      return match !== null && Number.parseInt(match[1]!, 10) === 1 && Number.parseInt(match[2]!, 10) === 1 && UPPER(match[3]!);
    }),
  );
  const start = pages[0]?.pageNumber ?? 1;
  // O título do capítulo 1 pode estar na página anterior à seção 1.1.
  const from = first === undefined ? start : first.pageNumber;
  const back = pages.find((page) => page.pageNumber > from + 100 && page.lines.some((line) => relativeSize(line, style) >= 1.4 && /^(BIBLIOGRAFIA|[IÍ]NDICE REMISSIVO)/iu.test(stripAccents(line.text.trim()))));
  const zones: DocumentZone[] = [];
  if (from > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from });
  if (back) zones.push({ label: "Bibliografia e índice", from: back.pageNumber, skip: true });
  return zones;
}

export const bookBoldriniV1: CaptureProfile = {
  id: "book-boldrini-v1",
  version: 2,
  label: "Boldrini e outros — Álgebra Linear",
  documentKind: "BOOK",
  description:
    'Álgebra Linear (Boldrini, Costa, Figueiredo e Wetzler), escaneada sem camada de texto: o app reconhece o texto (OCR) para achar a estrutura — capítulo, seção N.M, subseção N.M.K, exemplos e o bloco "Exercícios" de cada seção —, e toda a matemática vem da visão. A chave é "bloco + número". As respostas têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let secoes = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim().normalize("NFC");
        const match = SECTION.exec(text);
        if (match && UPPER(match[3]!)) {
          secoes++;
          if (/^EXERCICIOS/.test(stripAccents(match[3]!).toUpperCase())) blocos++;
        }
      }
    }
    return { score: Math.min(1, (secoes + blocos * 3) / (paginas * 1.5)), evidence: `${secoes} seções "N.M TÍTULO" e ${blocos} blocos de exercícios em ${paginas} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    // O que vem sob "Respostas…" é das respostas (outro perfil): fora daqui.
    const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
    const underAnswers = (draft: (typeof drafts)[number]): boolean => {
      let at: (typeof drafts)[number] | undefined = draft;
      while (at) {
        if ((at.kind === "SUBSECTION" || at.kind === "SECTION") && at.metadata["role"] === "respostas") return true;
        at = at.parentKey === null ? undefined : byKey.get(at.parentKey);
      }
      return false;
    };
    const keyed = rekey(
      drafts.filter((draft) => !underAnswers(draft)),
      (draft, parent) => {
        const parentNumber = parent?.number ?? null;
        if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
        if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
        if (draft.kind === "SUBSECTION") return draft.number === null ? null : `SUBSECTION:${draft.number}`;
        if (draft.kind === "EXAMPLE") return draft.number !== null && parentNumber !== null ? `EXAMPLE:${parentNumber}:${draft.number}` : null;
        if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
        if (draft.kind === "EXERCISE") return parentNumber !== null && draft.number !== null ? `QUESTION:${parentNumber}:${draft.number}` : null;
        return null;
      },
    );
    return bandExercises(drafts, stretchRegions(keyed, context.pages), context.pages).map((draft) => {
      const prompt = draft.kind === "EXERCISE" ? "alglin-escan-item" : "alglin-escan-teoria";
      const withCriterion = draft.kind === "EXERCISE_GROUP" ? { ...draft, needsMath: false } : withVisionAlways(draft, prompt);
      return draft.kind === "EXERCISE_GROUP" && draft.number !== null ? { ...withCriterion, metadata: { ...withCriterion.metadata, exercise: draft.number } } : withCriterion;
    });
  },

  isProtected(line) {
    const text = line.text.trim().normalize("NFC");
    return SUBSECTION.test(text) || (SECTION.test(text) && UPPER(SECTION.exec(text)![3]!)) || /^Exemplos?\b/u.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Álgebra Linear (Boldrini): capítulo, seção N.M, subseção N.M.K, exemplos numerados, bloco de exercícios (EXERCISE_GROUP) e exercício numerado."),
};

/** O título de um bloco de respostas: "1.7 RESPOSTAS", "1.7.1 Respostas de 1.4". */
export const isAnswersHeading = (line: TextLine): boolean => /^[^\p{L}\d]{0,3}\d{1,2}\.\s?\d{1,2}(\.\s?\d{1,2})?\s+Respostas\b/iu.test(line.text.trim().normalize("NFC"));
