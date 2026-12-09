import type { PageModel, TextLine } from "../page";
import { alglinAnswersProfile } from "./alglin-answers";
import { edoProfile, firstSpan, textOf, zonesFrom, type EdoConfig, type EdoTag } from "./edo-kit";

/**
 * `book-edo-patricia-v1` — *Equações Diferenciais Ordinárias*, de Patrícia Nunes da Silva (UERJ, 2005), 277 páginas, PDF de LaTeX
 * (Palatino com a matemática em Computer Modern, A4). O layout comum está em `edo-kit.ts`.
 *
 *     Capítulo N / Título           abertura: Palatino-Bold de 24,8 pt, em duas linhas
 *     N.M Título                    seção: Palatino-Bold de 17,2 pt; "N.M Exercícios" é a lista do capítulo
 *     N.M.K Título                  subseção: Palatino-Bold de 14,3 pt
 *     Definição / Exemplo / Observação / Teorema N.   rótulo em negrito de 12 pt, numerado dentro do capítulo
 *     7.1 Aplicações à Biologia     o capítulo 7 é de exercícios resolvidos: cada seção é uma lista, e o item traz a solução
 *     Capítulo 10 Respostas         as respostas por lista ("Exercícios 3.11"), em outra varredura (`book-edo-patricia-respostas-v1`)
 *
 * A chave da questão é o código da lista mais o número: `QUESTION:3.11:5`. A camada de texto da conta é de CMMI/CMR (a fração
 * sai em três linhas e a derivada perde a barra): a visão lê o recorte do item.
 */

const BOLD = /^(?:[A-Z]{6}\+)?Palatino-Bold/;
const isBoldSpan = (line: TextLine): boolean => BOLD.test(firstSpan(line)?.fontName ?? "");
const sizeIs = (line: TextLine, size: number, tolerance = 0.6): boolean => Math.abs((firstSpan(line)?.size ?? 0) - size) <= tolerance;

const CHAPTER = /^Cap[ií]tulo\s+(\d{1,2})$/;
const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const SUBSECTION = /^(\d{1,2}\.\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const LABEL = /^(Defini[çc][ãa]o|Exemplo|Observa[çc][ãa]o|Teorema|Proposi[çc][ãa]o|Lema|Corol[áa]rio)\s+(\d{1,3})\.(?:\s|$)/;
const QUESTION = /^(\d{1,3})\.(?:\s|$)/;

type Peek = (offset: number) => TextLine | undefined;

function heading(line: TextLine, peek: Peek, chapter: string | null): EdoTag | null {
  if (!isBoldSpan(line)) return null;
  const text = textOf(line);
  if (sizeIs(line, 24.8, 0.8)) {
    const m = CHAPTER.exec(text);
    if (!m) return null;
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 2; offset++) {
      const next = peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !sizeIs(next, 24.8, 0.8) || !isBoldSpan(next)) break;
      parts.push(textOf(next));
      lines++;
    }
    return { t: "chapter", number: m[1]!, title: parts.join(" "), lines };
  }
  if (sizeIs(line, 17.2)) {
    const m = SECTION.exec(text);
    if (!m) return null;
    let title = m[2]!;
    let lines = 1;
    const next = peek(1);
    if (next && next.pageNumber === line.pageNumber && sizeIs(next, 17.2) && isBoldSpan(next) && !SECTION.test(textOf(next)) && next.y0 - line.y1 < 8) {
      title = `${title} ${textOf(next)}`;
      lines = 2;
    }
    // "N.M Exercícios" é a lista do capítulo, e o capítulo 7 (exercícios resolvidos) é de listas por assunto.
    if (/^Exerc[ií]cios\b/.test(title) || chapter === "7") return { t: "group", code: m[1]!, title, lines };
    return { t: "section", level: "SECTION", number: m[1]!, title, lines };
  }
  if (sizeIs(line, 14.3)) {
    const m = SUBSECTION.exec(text);
    if (m) return { t: "section", level: "SUBSECTION", number: m[1]!, title: m[2]! };
    return null;
  }
  if (sizeIs(line, 12, 0.5)) {
    const m = LABEL.exec(text);
    if (!m) return null;
    const label = `${m[1]} ${m[2]}`;
    return m[1] === "Exemplo" ? { t: "example", number: m[2]!, label } : { t: "block", label, title: label };
  }
  return null;
}

const openerOf = (page: PageModel): boolean => page.lines.some((line) => sizeIs(line, 24.8, 0.8) && isBoldSpan(line) && /^Cap[ií]tulo\s+1$/.test(textOf(line)));

export const EDO_PATRICIA: EdoConfig = {
  id: "book-edo-patricia-v1",
  version: 1,
  label: "Patrícia Nunes da Silva — Equações Diferenciais Ordinárias",
  description:
    'Equações Diferenciais Ordinárias (Patrícia Nunes da Silva, UERJ), PDF de LaTeX em Palatino: capítulos "Capítulo N", seções "N.M" em negrito de 17 pt, "N.M Exercícios" como lista, rótulos "Definição/Exemplo/Teorema N." e o capítulo 7 de exercícios resolvidos. A conta (fração, derivada) a camada perde: a visão lê o recorte.',
  bookPrompt: 'O documento é a apostila de Equações Diferenciais Ordinárias de Patrícia Nunes da Silva: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo e definição (EXAMPLE, CONTENT), lista "N.M Exercícios" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  recognize(line, context) {
    const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? null;
    const tag = heading(line, context.peek.bind(context) as Peek, chapter);
    if (tag) return tag;
    const group = context.open.some((element) => element.kind === "EXERCISE_GROUP");
    const m = QUESTION.exec(textOf(line));
    if (group && m && line.x0 <= (context.columnLeft ?? 0) + 20 && !isBoldSpan(line)) return { t: "question", n: Number.parseInt(m[1]!, 10) };
    return null;
  },
  isHeading: (line) => heading(line, () => undefined, null) !== null,
  zones: (pages) =>
    zonesFrom(pages, {
      isOpener: openerOf,
      isAnswers: (page) => page.lines.some((line) => sizeIs(line, 24.8, 0.8) && isBoldSpan(line) && /^Respostas$/.test(textOf(line))),
      isBack: (page) => page.lines.some((line) => sizeIs(line, 24.8, 0.8) && isBoldSpan(line) && /^Bibliografia$/.test(textOf(line))),
    }),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (!isBoldSpan(line)) continue;
        const text = textOf(line);
        if (sizeIs(line, 24.8, 0.8) && CHAPTER.test(text)) capitulos++;
        else if (sizeIs(line, 17.2) && SECTION.test(text)) secoes++;
        else if (sizeIs(line, 12, 0.5) && LABEL.test(text)) rotulos++;
      }
    }
    return { score: Math.min(1, (capitulos * 4 + secoes * 2 + rotulos) / (paginas * 1.2)), evidence: `${capitulos} capítulos, ${secoes} seções "N.M" e ${rotulos} rótulos "Definição/Exemplo N." em ${paginas} páginas` };
  },
  paragraph: { gap: 1.45, indent: null, afterMath: true },
  extend: { topMargin: 60, bottomMargin: 50 },
  // O cabeçalho corrente de uma página quase em branco ("CAPÍTULO 1. INTRODUÇÃO") que a mobília não pegou.
  tidy: (drafts) => drafts.filter((draft) => !/^CAP[ÍI]TULO\s+\d+\./.test(draft.text.trim())),
};

export const bookEdoPatriciaV1 = edoProfile(EDO_PATRICIA);

/** As respostas do capítulo 10: uma coluna só, o título "Exercícios N.M" abre a lista, e a visão lê o bloco inteiro. */
export const bookEdoPatriciaRespostasV1 = alglinAnswersProfile({
  id: "book-edo-patricia-respostas-v1",
  label: "Patrícia — respostas dos exercícios",
  description: 'O capítulo 10 ("Respostas") da apostila de Patrícia Nunes da Silva: uma lista por "Exercícios N.M", uma resposta por número, lida pela visão e repartida pela aprovação (ADR 0017).',
  visionPrompt: "apostilas-resposta-patricia",
  topMargin: 75,
  bottomMargin: 60,
  columns: 1,
  isHeading: (text) => /^Exerc[ií]cios\s+\d{1,2}\.\d{1,2}\s*$/.test(text),
});
