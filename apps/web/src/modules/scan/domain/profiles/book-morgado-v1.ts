import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { measureStyle, relativeSize } from "../typography";
import { rekey, withVisionCriterion } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-morgado-v1` — *Análise Combinatória e Probabilidade* (Morgado, Pitombeira, Carvalho e Fernandez; Coleção
 * do Professor de Matemática, SBM), PDF **escaneado** com camada de OCR embutida (Acrobat Paper Capture).
 *
 * O livro: capítulo "2 Combinações e Permutações" (17 pt), seção "2.1 Introdução" (14 pt), "Exemplo 2.1." com a
 * solução na sequência, teoremas e definições no corpo, e, no fim de cada seção, o bloco **"Exercícios"** com a
 * numeração recomeçando em 1 (1., 2., …, com partes a), b)). As respostas (cap. 7) e as soluções (cap. 8) são
 * outras varreduras, sobre as mesmas páginas deste PDF (`book-morgado-respostas-v1` e `book-morgado-solucoes-v1`).
 *
 * **A camada de OCR e a visão.** A camada acerta as palavras e erra a matemática ("f : A B" sem a seta, "h2m3" no
 * lugar de h₂m₃). O texto corrido sai da camada; o item que tem sinal de matemática (`mathSignals`, em
 * `estat-kit-morgado-ross.ts`) vai à visão inteiro, com o prompt `estat-mr-item` (exercício) ou `estat-mr-teoria` (o resto).
 *
 * **A chave estável** é a seção + o número: `QUESTION:<seção>:<número>` ("QUESTION:2.1:6"), e a letra da
 * subquestão depois dela ("QUESTION:2.1:6:a"; a subquestão nasce na aprovação, ADR 0012, e vira "2.1.6.a" no
 * acervo). O bloco é `GROUP:<seção>` (o `originalLabel` "2.1" é o que o plano de respostas liga ao exercício),
 * a seção é `SECTION:<seção>`, o capítulo `CHAPTER:<n>` e o exemplo `EXAMPLE:<n.m>`. A chave não depende da
 * página nem da ordem de leitura: é a mesma numa recaptura. Teoria e figura (`CONTENT:p<página>…`,
 * `FIGURE:p<página>:<y>`) não têm número no livro, e a chave delas é a posição.
 */

const CHAPTER = /^(\d{1,2})\s+(\p{Lu}[\p{L} ,:'’-]{2,70})$/u;
const SECTION = /^(\d{1,2})\.(\d{1,2})\.?\s+(\p{L}.{1,90})$/u;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,2})\s*[.:]?\s*(.*)$/i;
const EXERCISES = /^Exerc[ií]cios\.?$/i;
const NUMBERED = /^(\d{1,2})\s*\.\s*(.*)$/;
const LETTER = /^\(?([a-z])\)\s*(.*)$/;
/** Teorema, definição e semelhantes: o item de teoria do livro, com a primeira frase de título. */
const THEORY = /^(Teorema|Defini[cç][aã]o|Proposi[cç][aã]o|Lema|Corol[aá]rio|Observa[cç][aã]o|Princ[ií]pio)\b\s*(\d{1,2})?\s*[.:]/i;

const fold = (line: TextLine) => stripAccents(line.text).normalize("NFC").trim();

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "SECTION", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

/** O título que continua na linha de baixo, no mesmo corpo ("Espaço Amostral e Probabilidades de / Laplace"). */
function continuation(context: WalkContext, size: number): string[] {
  const rest: string[] = [];
  for (let offset = 1; offset <= 2; offset++) {
    const next = context.peek(offset);
    if (!next || next.pageNumber !== context.line.pageNumber || Math.abs(next.size - size) > 0.6) break;
    if (next.y0 - (rest.length === 0 ? context.line.y1 : context.peek(offset - 1)!.y1) > size * 0.8) break;
    rest.push(next.text.trim());
  }
  return rest;
}

const sectionOf = (context: WalkContext): string | null => {
  const section = [...context.open].reverse().find((element) => element.kind === "SECTION");
  return section?.number ?? null;
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line, style } = context;
  const text = line.text.trim().normalize("NFC");
  const ratio = relativeSize(line, style);

  if (ratio >= 1.55) {
    const chapter = CHAPTER.exec(text);
    if (chapter) {
      const rest = continuation(context, line.size);
      return {
        kind: "CHAPTER",
        label: `${chapter[1]}`,
        number: chapter[1] ?? null,
        title: [chapter[2]!.trim(), ...rest].join(" "),
        extent: "heading",
        lines: 1 + rest.length,
        confidence: { pattern: 0.95, typography: 0.95 },
        evidence: ["capítulo numerado em corpo de título", `corpo ${ratio.toFixed(2)}× o do livro`],
      };
    }
  }

  if (ratio >= 1.25 && ratio < 1.55) {
    const section = SECTION.exec(text);
    if (section) {
      const rest = continuation(context, line.size);
      const code = `${Number.parseInt(section[1]!, 10)}.${Number.parseInt(section[2]!, 10)}`;
      return {
        kind: "SECTION",
        label: code,
        number: code,
        title: [section[3]!.trim(), ...rest].join(" "),
        extent: "heading",
        lines: 1 + rest.length,
        confidence: { pattern: 0.95, typography: 0.92 },
        evidence: ["seção N.M em corpo de título", `corpo ${ratio.toFixed(2)}× o do livro`],
      };
    }
  }

  /*
    A seção cujo número a camada de OCR leu depois do título ("Combinações simples" / "2.3", na mesma altura): o
    título vem primeiro na ordem de leitura, e o número é uma linha à parte, do mesmo corpo.
  */
  if (ratio >= 1.25 && ratio < 1.55 && !/^\d/.test(text) && text.length <= 90) {
    const titles = [text];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || Math.abs(next.size - line.size) > 0.6) break;
      const alone = /^(\d{1,2})\.(\d{1,2})$/.exec(next.text.trim());
      if (alone) {
        const code = `${Number.parseInt(alone[1]!, 10)}.${Number.parseInt(alone[2]!, 10)}`;
        return {
          kind: "SECTION",
          label: code,
          number: code,
          title: titles.join(" "),
          extent: "heading",
          lines: 1 + offset,
          confidence: { pattern: 0.9, typography: 0.9 },
          evidence: ["seção N.M com o número depois do título, na mesma altura", `corpo ${ratio.toFixed(2)}× o do livro`],
        };
      }
      if (Math.abs(next.y0 - line.y0) < 6 || next.y0 - line.y1 > line.size * 0.9) break;
      titles.push(next.text.trim());
    }
  }

  // O número antes do título ("6.1" / "Apêndice 1: Demonstração…"): o mesmo caso, na outra ordem.
  const lone = /^(\d{1,2})\.(\d{1,2})$/.exec(text);
  if (lone && ratio >= 1.25 && ratio < 1.55) {
    const titles: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || Math.abs(next.size - line.size) > 0.6) break;
      if (titles.length === 0 ? Math.abs(next.y0 - line.y0) > 8 : next.y0 - context.peek(offset - 1)!.y1 > line.size * 0.9) break;
      titles.push(next.text.trim());
    }
    if (titles.length > 0) {
      const code = `${Number.parseInt(lone[1]!, 10)}.${Number.parseInt(lone[2]!, 10)}`;
      return {
        kind: "SECTION",
        label: code,
        number: code,
        title: titles.join(" "),
        extent: "heading",
        lines: 1 + titles.length,
        confidence: { pattern: 0.9, typography: 0.9 },
        evidence: ["seção N.M com o número antes do título, na mesma altura", `corpo ${ratio.toFixed(2)}× o do livro`],
      };
    }
  }

  const example = EXAMPLE.exec(text);
  if (example && ratio <= 1.2) {
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${example[1]}`,
      number: example[1] ?? null,
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.95, layout: 0.85 },
      evidence: ["Exemplo N.M seguido da solução"],
    };
  }

  // O bloco "Exercícios" fecha cada seção; o código dele é o da seção aberta.
  if (EXERCISES.test(fold(line)) && ratio >= 1 && ratio <= 1.4) {
    const code = sectionOf(context);
    return {
      kind: "EXERCISE_GROUP",
      label: code,
      number: code,
      title: "Exercícios",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.8 },
      evidence: ["título \"Exercícios\" no fim da seção", code === null ? "sem seção aberta" : `seção ${code}`],
    };
  }

  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  const numbered = NUMBERED.exec(text);
  if (numbered && inGroup && ratio <= 1.2) {
    const number = Number.parseInt(numbered[1]!, 10);
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    // A numeração recomeça em 1 em cada bloco; seguir o anterior é a evidência forte, e pular até 3 é o OCR que perdeu um número.
    if (number === before + 1 || (number > before && number <= before + 3)) {
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        extent: "until-boundary",
        title: null,
        lines: 1,
        confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, typography: 0.85 },
        evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && context.open.at(-1)?.kind === "EXERCISE") {
    const previous = context.lastSibling("ITEM");
    const expected = previous?.number ? String.fromCharCode(previous.number.charCodeAt(0) + 1) : "a";
    if (letter[1] === expected) {
      return {
        kind: "ITEM",
        label: `${letter[1]})`,
        number: letter[1] ?? null,
        title: null,
        extent: "paragraph",
        lines: 1,
        confidence: { pattern: 0.9, layout: 0.85 },
        evidence: ["letra seguida de parêntese, na sequência do exercício"],
      };
    }
  }

  const theory = THEORY.exec(text);
  if (theory && ratio <= 1.2 && !inGroup) {
    const title = theory[2] ? `${theory[1]} ${theory[2]}` : theory[1]!;
    return {
      kind: "SUBSECTION",
      label: `${title}.`,
      number: theory[2] ?? null,
      title,
      extent: "paragraph",
      lines: 1,
      confidence: { pattern: 0.85, layout: 0.8 },
      evidence: [`item de teoria: ${title}`],
    };
  }
  return null;
}

/**
 * As zonas: a abertura do livro (capa, sumário, prefácio) e, do capítulo 7 em diante, as respostas, as soluções,
 * as referências e o índice — varridos à parte, pelos outros dois perfis, com `pageFrom`/`pageTo`.
 */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const style = measureStyle(pages.flatMap((page) => page.lines));
  const big = (page: PageModel, pattern: RegExp, min: number): boolean =>
    page.lines.some((line) => relativeSize(line, style) >= min && pattern.test(line.text.trim().normalize("NFC")));
  const first = pages.find((page) => big(page, /^1\s+Introdu[cç][aã]o$/i, 1.55));
  const answers = pages.find((page) => big(page, /^7\s+Respostas dos Exerc[ií]cios$/i, 1.55));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (answers) zones.push({ label: "Respostas, soluções, referências e índice", from: answers.pageNumber, skip: true });
  return zones;
}

export const bookMorgadoV1: CaptureProfile = {
  id: "book-morgado-v1",
  version: 1,
  label: "Morgado — Análise Combinatória e Probabilidade",
  documentKind: "BOOK",
  description:
    'Análise Combinatória e Probabilidade (Morgado e outros, SBM), escaneado com camada de OCR: capítulo, seção N.M, exemplos, teoremas e o bloco "Exercícios" de cada seção, com a chave "seção + número + letra". O texto vem da camada; a visão lê só o item com sinal de matemática. As respostas e as soluções têm perfis próprios.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const style = measureStyle(sample.flatMap((page) => page.lines));
    let secoes = 0;
    let exemplos = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim().normalize("NFC");
        const ratio = relativeSize(line, style);
        if (ratio >= 1.25 && SECTION.test(text)) secoes++;
        else if (EXAMPLE.test(text)) exemplos++;
        else if (EXERCISES.test(stripAccents(text)) && ratio >= 1) blocos++;
      }
    }
    return {
      score: Math.min(1, (secoes * 2 + exemplos + blocos * 3) / (paginas * 1.5)),
      evidence: `${secoes} seções N.M, ${exemplos} exemplos e ${blocos} blocos "Exercícios" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  /**
   * A chave estável, o critério de visão e o grupo: o texto da camada sem a quebra de linha e, no item que a
   * camada não representa, o prompt da visão.
   */
  refineDrafts(drafts) {
    const keyed = rekey(drafts, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") return draft.number === null ? null : `EXAMPLE:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    return keyed.map((draft) => {
      const prompt = draft.kind === "EXERCISE" ? "estat-mr-item" : "estat-mr-teoria";
      const withCriterion = withVisionCriterion(draft, prompt);
      return draft.kind === "EXERCISE_GROUP" && draft.number !== null
        ? { ...withCriterion, metadata: { ...withCriterion.metadata, exercise: draft.number } }
        : withCriterion;
    });
  },

  isProtected(line, style) {
    const text = line.text.trim().normalize("NFC");
    const ratio = relativeSize(line, style);
    return (ratio >= 1.25 && (SECTION.test(text) || CHAPTER.test(text))) || (EXERCISES.test(stripAccents(text)) && ratio >= 1) || EXAMPLE.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Análise Combinatória e Probabilidade: capítulo, seção N.M, exemplo, item de teoria, bloco de exercícios (EXERCISE_GROUP) e exercício numerado com partes a), b)."),
};
