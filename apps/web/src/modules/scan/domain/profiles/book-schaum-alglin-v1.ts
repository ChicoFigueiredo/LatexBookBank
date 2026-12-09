import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { DocLine, ScanDocument } from "../document";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { decodeSchaumText } from "../schaum-symbols";
import { extendRegions, markVision, realFigures, sentenceCase } from "./alglin-sl-kit";
import { marginOf } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-schaum-alglin-v1` — *Álgebra Linear*, 4ª ed., de Lipschutz e Lipson (Coleção Schaum, Bookman, em português),
 * 431 páginas, PDF digital (Helvetica e Times padrão, `MathematicalPi-One`).
 *
 * O livro, como o PDF o entrega (595 × 794 pt; o cabeçalho corrente fica acima da linha 56):
 *
 *     Capítulo N / Título        abertura: "Capítulo N" em Helvetica negrito de 26 pt e o título em Helvetica de 30 pt
 *     N.M TÍTULO                 seção, Helvetica negrito de 11 pt em caixa-alta; título sem número, a subseção
 *     Exemplo N.M                rótulo em Helvetica negrito-oblíquo de 9 pt; o corpo é Times de 10 pt
 *     Teorema N.M …              teoria rotulada (Teorema, Definição, Corolário, Lema, Proposição, OBSERVAÇÃO)
 *     Problemas Resolvidos       "N.M enunciado" em 10 pt e, logo abaixo, a solução em 9 pt, recuada
 *     Problemas Complementares   "N.M enunciado" sem solução; a numeração continua a dos resolvidos
 *     Respostas dos Problemas Complementares   "N.M" em Times negrito de 9 pt, uma resposta por problema
 *
 * **A matemática é, em boa parte, desenho vetorial** (vetor, matriz, fração, norma, somatório): a camada de texto só traz a
 * prosa e as contas simples. Por isso a camada dá a estrutura (o número do item, a ordem, a prosa) e a **visão lê o recorte
 * do item inteiro**, com o recorte estendido até os desenhos (`alglin-kit.ts`).
 *
 * **O que cada coisa vira.** Capítulo `CHAPTER`; seção `SECTION`; título sem número `SUBSECTION`; o item de teoria rotulado
 * (a primeira frase vira o título, D76) `SUBSECTION` + `CONTENT`; parágrafo `CONTENT`; "Exemplo N.M" `EXAMPLE`;
 * "Problemas Resolvidos" e "Problemas Complementares" cada um um `EXERCISE_GROUP` com um `QUESTION` por problema; cada
 * resposta do fim do capítulo um `ANSWER` na raiz, que a aprovação leva à questão do mesmo número (`answersTo: "QUESTION"`).
 *
 * **A chave estável** do problema é o grupo (capítulo + S/P) e o número impresso: `QUESTION:3.S:3.14` é o problema
 * **resolvido** 3.14, `QUESTION:3.P:3.38` o **complementar** 3.38, e a parte (b) dele "3.38-b" no acervo (ADR 0012). O
 * número impresso é único no livro, por isso a resposta casa pelo número.
 *
 * **A solução** do problema resolvido vai para a Resolução: o prompt `schaum-al-resolvido` pede a palavra SOLUÇÃO sozinha
 * numa linha entre o enunciado e a solução, e a aprovação corta ali (ADR 0017). A **resposta** do complementar vai para
 * `answerLatex`.
 *
 * Fora do escopo, declarado: a capa, o prefácio e o sumário; os apêndices e o índice; o que está dentro de um gráfico.
 */

const FRONT_LABEL = "Capa, prefácio e sumário";
const BODY_LABEL = "Capítulos";
const BACK_LABEL = "Apêndices e índice";

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();

const CHAPTER = /^Cap[íi]tulo\s+(\d{1,2})$/i;
const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const NUMBERED = /^(\d{1,2})\.(\d{1,3})(?:\s+(\S.*))?$/;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,3})\b/;
const LEAD = /^(Teorema|Defini[çc][ãa]o|Corol[áa]rio|Lema|Proposi[çc][ãa]o|Observa[çc][ãa]o|OBSERVA[ÇC][ÃA]O|Propriedade|Regra|Algoritmo|Princ[ií]pio|Nota)(?:\s+\d{1,2}\.\d{1,3})?(?=[\s:.(]|$)/;
const APPENDIX = /^Ap[êe]ndice\s+[A-D]$/i;
const SOLVED = /^Problemas Resolvidos$/i;
const SUPP = /^Problemas Complementares$/i;
const ANSWERS = /^Respostas dos Problemas Complementares$/i;
/** As palavras com que a solução do exemplo continua depois de uma conta: não abrem parágrafo de teoria. */
const CONTINUES = /^(Ent[ãa]o|Assim|Logo|Portanto|Aqui|Como|Note|Observe|Resolvendo|Substituindo|Para|Suponha|Pela|Pelo|Usando|Isso|Esse|Essa|Dessa|Desse|Seja|Sejam|Contudo|Tamb[ée]m|Dado|Dados|Se|Em|Ou|Mas)\b/;

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find((page) => page.lines.some((line) => line.size >= 24 && CHAPTER.test(textOf(line))));
  const zones: DocumentZone[] = [];
  if (opener && opener.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opener) zones.push({ label: BODY_LABEL, from: opener.pageNumber });
  const back = sorted.find((page) => opener !== undefined && page.pageNumber > opener.pageNumber && page.lines.some((line) => line.size >= 20 && APPENDIX.test(textOf(line))));
  if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  return zones;
}

type Mode = "theory" | "solved" | "supp" | "answers";

const modes = new WeakMap<ScanDocument, Mode[]>();

/** Em que parte do capítulo cada linha está: lida uma vez pelos títulos de bloco. */
function modeOf(doc: ScanDocument, line: DocLine): Mode {
  let table = modes.get(doc);
  if (!table) {
    table = [];
    let mode: Mode = "theory";
    for (const other of doc.lines) {
      const text = textOf(other);
      if (other.size >= 24 && CHAPTER.test(text)) mode = "theory";
      else if (other.size >= 10.4 && other.size <= 12.5) {
        if (SOLVED.test(text)) mode = "solved";
        else if (SUPP.test(text)) mode = "supp";
        else if (ANSWERS.test(text)) mode = "answers";
      }
      table[other.order] = mode;
    }
    modes.set(doc, table);
  }
  return table[line.order] ?? "theory";
}

const pageLefts = new WeakMap<ScanDocument, Map<number, number>>();

/** A margem esquerda do corpo da página: o menor começo das linhas de corpo (10 pt). */
function leftOf(doc: ScanDocument, pageNumber: number): number {
  let cache = pageLefts.get(doc);
  if (!cache) pageLefts.set(doc, (cache = new Map()));
  const known = cache.get(pageNumber);
  if (known !== undefined) return known;
  const xs = doc.lines.filter((line) => line.pageNumber === pageNumber && line.size >= 9.5 && line.size <= 11 && line.text.length >= 25).map((line) => line.x0);
  const all = doc.lines.filter((line) => line.pageNumber === pageNumber && line.size >= 8.5).map((line) => line.x0);
  const left = xs.length > 0 ? Math.min(...xs) : all.length > 0 ? Math.min(...all) : 0;
  cache.set(pageNumber, left);
  return left;
}

const chapterOf = (context: WalkContext): number | null => {
  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  const n = chapter?.number === null || chapter?.number === undefined ? NaN : Number.parseInt(chapter.number, 10);
  return Number.isFinite(n) ? n : null;
};

const note = (text: string): AnchorMatch => ({
  kind: "NOTE",
  label: text,
  number: null,
  title: null,
  extent: "heading",
  lines: 1,
  confidence: { pattern: 0.9, typography: 0.9 },
  evidence: ["linha de fronteira (some na refinação)"],
  metadata: { boundary: 1 },
});

function classify(context: WalkContext): AnchorMatch | null {
  const { line, doc } = context;
  const text = textOf(line);
  if (text === "") return null;
  const mode = modeOf(doc, line);

  // -- Capítulo
  const chapter = line.size >= 24 ? CHAPTER.exec(text) : null;
  if (chapter) {
    const number = chapter[1]!;
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 26 || next.y0 - line.y0 > 220) break;
      parts.push(textOf(next));
      lines++;
    }
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title: parts.join(" ").replace(/\s+/g, " ").replace(/,$/, "").trim() || null,
      extent: "heading",
      lines,
      confidence: { pattern: 0.97, typography: 0.95 },
      evidence: ['abertura de capítulo: "Capítulo N" em Helvetica de 26 pt e o título em 30 pt'],
    };
  }

  const heading = line.size >= 10.4 && line.size <= 12.5;
  if (heading && SOLVED.test(text)) {
    const n = chapterOf(context) ?? 0;
    return { kind: "EXERCISE_GROUP", label: "Problemas Resolvidos", number: `${n}.S`, title: "Problemas Resolvidos", extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.9 }, evidence: ['bloco "Problemas Resolvidos"'], metadata: { exercise: `${n}.S` } };
  }
  if (heading && SUPP.test(text)) {
    const n = chapterOf(context) ?? 0;
    return { kind: "EXERCISE_GROUP", label: "Problemas Complementares", number: `${n}.P`, title: "Problemas Complementares", extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.9 }, evidence: ['bloco "Problemas Complementares"'], metadata: { exercise: `${n}.P` } };
  }
  if (heading && ANSWERS.test(text)) return note(text);

  const left = leftOf(doc, line.pageNumber);

  // -- Respostas do fim do capítulo: "1.41" (e a resposta, em desenho ou em texto, até a próxima)
  if (mode === "answers") {
    const m = NUMBERED.exec(text);
    if (m && line.x0 <= left + 12 && line.size >= 8.5 && line.size <= 10.5) {
      const number = `${m[1]}.${m[2]}`;
      return {
        kind: "ANSWER",
        label: `${number}`,
        number,
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.9, continuity: 0.9 },
        evidence: [`resposta do problema complementar ${number}`],
        metadata: { answersTo: "QUESTION", exercise: `${m[1]}.R` },
      };
    }
    return null;
  }

  // -- Problemas
  if (mode === "solved" || mode === "supp") {
    const m = NUMBERED.exec(text);
    const n = chapterOf(context);
    if (m && n !== null && Number.parseInt(m[1]!, 10) === n && line.size >= 8.8 && line.x0 <= left + 14) {
      const number = `${m[1]}.${m[2]}`;
      const code = `${n}.${mode === "solved" ? "S" : "P"}`;
      const previous = context.lastSibling("QUESTION");
      const prev = previous?.number === null || previous?.number === undefined ? null : Number.parseInt(previous.number.split(".")[1] ?? "", 10);
      const own = Number.parseInt(m[2]!, 10);
      const bare = m[3] === undefined;
      if (prev === null ? !bare : bare ? own === prev + 1 : own >= prev && own <= prev + 6) {
        return {
          kind: "QUESTION",
          label: `${number}`,
          number,
          title: null,
          extent: "until-boundary",
          lines: 1,
          confidence: { pattern: 0.95, typography: 0.9, continuity: prev !== null && own === prev + 1 ? 0.95 : 0.7 },
          evidence: [`problema ${mode === "solved" ? "resolvido" : "complementar"} "${number}" em Times de 10 pt na margem`],
          metadata: { exercise: code, ...(mode === "solved" ? { solved: 1 } : {}) },
        };
      }
    }
    // O subtítulo do grupo ("Vetores de Rn"): Helvetica oblíquo de 11 pt, sozinho; fecha o problema aberto.
    if (heading && line.italic && /Helvetica/.test(line.fontName) && text.length <= 90 && !/[.;]$/.test(text)) return note(text);
    return null;
  }

  // -- Teoria
  if (heading && line.bold && /Helvetica/.test(line.fontName)) {
    const section = SECTION.exec(text);
    if (section && /^[^a-z]*$/.test(section[2]!.replace(/\b[RC]n\b|\bR\d\b/g, ""))) {
      return {
        kind: "SECTION",
        label: section[1]!,
        number: section[1]!,
        title: sentenceCase(section[2]!),
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.92 },
        evidence: ['seção "N.M TÍTULO" em Helvetica negrito de 11 pt'],
      };
    }
    if (!/^\d/.test(text) && text.length <= 90 && !/[.,;]$/.test(text) && context.open.some((element) => element.kind === "SECTION" || element.kind === "CHAPTER")) {
      return { kind: "SUBSECTION", label: null, number: null, title: text, extent: "heading", lines: 1, confidence: { pattern: 0.85, typography: 0.9 }, evidence: ["título em Helvetica negrito de 11 pt, sem número"] };
    }
  }

  const example = EXAMPLE.exec(text);
  if (example && line.size <= 10.5) {
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${example[1]}`,
      number: example[1]!,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: ['rótulo "Exemplo N.M" em Helvetica negrito-oblíquo; vai até a próxima âncora de teoria'],
      closes: ["EXAMPLE"],
    };
  }

  const lead = LEAD.exec(text);
  if (lead && line.size >= 9.5 && line.size <= 10.5 && context.open.some((element) => element.kind === "SECTION" || element.kind === "SUBSECTION" || element.kind === "CHAPTER")) {
    const label = lead[0].trim();
    return {
      kind: "SUBSECTION",
      label,
      number: null,
      title: null,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.85 },
      evidence: [`item de teoria "${label}": o parágrafo inteiro, a primeira frase vira o título`],
      closes: ["EXAMPLE"],
      metadata: { leadLabel: label },
    };
  }

  // -- Parágrafo de teoria: a primeira linha recuada.
  const top = [...context.open].reverse().find((element) => element.kind !== "CONTENT");
  if (!top || !["CHAPTER", "SECTION", "SUBSECTION", "EXAMPLE"].includes(top.kind)) return null;
  const body = 10;
  if (line.size < 0.92 * body || line.size > 1.08 * body) return null;
  const indent = line.x0 - marginOf(context);
  if (indent < 0.9 * body || indent > 2.6 * body) return null;
  if (text.length < (top.kind === "EXAMPLE" ? 90 : 20) || !/^[\p{Lu}\d(“"]/u.test(text)) return null;
  if (top.kind === "EXAMPLE" && CONTINUES.test(text)) return null;
  const previous = context.doc.lines[line.order - 1];
  if (previous && previous.pageNumber === line.pageNumber && Math.abs(previous.y0 - line.y0) < 3) return null;
  return {
    kind: "CONTENT",
    label: null,
    number: null,
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.85, layout: 0.9 },
    evidence: ["primeira linha recuada: começa um parágrafo de teoria"],
    ...(top.kind === "EXAMPLE" ? { closes: ["EXAMPLE" as ScanKind] } : {}),
  };
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "ANSWER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "NOTE", "FIGURE"],
  QUESTION: ["FIGURE"],
  ANSWER: ["FIGURE"],
};

export const bookSchaumAlglinV1: CaptureProfile = {
  id: "book-schaum-alglin-v1",
  version: 1,
  label: "Schaum — Álgebra Linear (Lipschutz e Lipson)",
  documentKind: "BOOK",
  description:
    'Álgebra Linear, 4ª ed., de Lipschutz e Lipson (Coleção Schaum, Bookman, em português), PDF digital: capítulo, seção "N.M", teoria, exemplos, problemas resolvidos (enunciado e solução), problemas complementares com a resposta do fim do capítulo, e figuras. A camada dá a estrutura e a prosa; a conta, que em boa parte é desenho vetorial, é lida pela visão no recorte do item.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ANSWER", "NOTE", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let blocos = 0;
    let exemplos = 0;
    let problemas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (SOLVED.test(text) || SUPP.test(text) || ANSWERS.test(text)) blocos++;
        else if (EXAMPLE.test(text)) exemplos++;
        else if (line.size >= 8.8 && line.size <= 10.5 && /^\d{1,2}\.\d{1,3}\s+\S/.test(text)) problemas++;
      }
    }
    return {
      score: Math.min(1, (blocos * 3 + Math.min(exemplos, paginas) + Math.min(problemas, paginas * 3) / 2) / (paginas * 2)),
      evidence: `${blocos} cabeçalhos de "Problemas Resolvidos/Complementares/Respostas", ${exemplos} "Exemplo N.M" e ${problemas} problemas "N.M" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const text = textOf(line);
    return (line.size >= 24 && CHAPTER.test(text)) || (line.size >= 8.5 && line.size <= 10.5 && line.x0 < 130 && /^\d{1,2}\.\d{1,3}(?:\s+\S.*)?$/.test(text)) || (line.size >= 10.4 && line.size <= 12.5 && (SOLVED.test(text) || SUPP.test(text) || ANSWERS.test(text)));
  },
  singleColumn: true,
  decodeSpanText: decodeSchaumText,
  zones: zonesOf,

  refineDrafts(drafts, context) {
    const pages = context.pages;
    // As linhas de fronteira (subtítulo do grupo, título das respostas) só serviram para fechar o item aberto.
    const kept = realFigures(drafts.filter((draft) => draft.metadata["boundary"] !== 1), pages);
    const extended = extendRegions(kept, pages, { bottomBound: (page) => page.height - 36 });
    return markVision(extended, pages, {
      of: (draft) => (draft.kind === "QUESTION" ? (draft.metadata["solved"] === 1 ? "schaum-al-resolvido" : "schaum-al-item") : draft.kind === "ANSWER" ? "schaum-al-resposta" : "schaum-al-texto"),
      always: (draft) => draft.kind === "ANSWER" || draft.kind === "QUESTION",
    });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o Schaum de Álgebra Linear (Lipschutz e Lipson), em português: capítulo (CHAPTER), seção (SECTION), exemplo (EXAMPLE), bloco de problemas (EXERCISE_GROUP), problema (QUESTION) e resposta (ANSWER).",
    ),
};
