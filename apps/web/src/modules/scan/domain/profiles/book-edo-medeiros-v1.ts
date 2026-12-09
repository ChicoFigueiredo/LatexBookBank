import type { PageModel, TextLine } from "../page";
import { edoProfile, firstSpan, textOf, zonesFrom, type EdoConfig, type EdoTag } from "./edo-kit";

/**
 * `book-edo-medeiros-v1` — *Equações Diferenciais Ordinárias*, de Adriano A. Medeiros e Milton de L. Oliveira (UFPB), 138 páginas,
 * PDF de LaTeX (pdfTeX, fontes Type 3 na prosa e Computer Modern na conta, carta 612×792). **Livro só de teoria**: não traz
 * exercícios nem gabarito, e entra como os teóricos de Álgebra Linear (`book-alglin-axler-v1`): teoria (`CONTENT`) e exemplos
 * (`EXAMPLE`), sem lista de exercícios. O layout comum está em `edo-kit.ts`.
 *
 *     Capítulo N / Título           abertura: Type 3 de 24,8 pt, em até três linhas; "Apêndice A / Preliminares" é o capítulo A
 *     N.M Título                    seção: 17,2 pt; "N.M.K Título", subseção de 14,3 pt
 *     Definição / Teorema / Lema / Corolário / Proposição / Observação N    rótulo no começo da linha, numerado pelo livro
 *     Exemplo N                     o exemplo, até o próximo rótulo ou título
 *     Prova.                        a demonstração
 *     Bibliografia                  fecha o livro
 *
 * As fontes Type 3 perdem a ligatura "fi" ("denição", "vericar") na camada de texto: **todo item vai à visão**
 * (`alwaysVision`), e o texto da camada serve só à estrutura e à geometria do recorte.
 */

const sizeIs = (line: TextLine, size: number, tolerance = 0.6): boolean => Math.abs((firstSpan(line)?.size ?? 0) - size) <= tolerance;

const CHAPTER = /^(?:Cap[ií]tulo\s+(\d{1,2})|Ap[êe]ndice\s+([A-Z]))$/;
const SECTION = /^((?:\d{1,2}|[A-Z])\.\d{1,2})\s+(\S.*)$/;
const SUBSECTION = /^((?:\d{1,2}|[A-Z])\.\d{1,2}\.\d{1,2})\s+(\S.*)$/;
// A ligatura "fi" some na camada: "Denição". O número vem logo depois do rótulo, e o texto do enunciado em seguida.
const LABEL = /^(Defini[çc][ãa]o|Deni[çc][ãa]o|Teorema|Lema|Corol[áa]rio|Proposi[çc][ãa]o|Observa[çc][ãa]o|Exemplo)\s+(\d{1,3})(?=[\s.(]|$)/;
const PROOF = /^(Prova|Demonstra[çc][ãa]o)\.(?:\s|$)/;

type Peek = (offset: number) => TextLine | undefined;

function heading(line: TextLine, peek: Peek): EdoTag | null {
  const text = textOf(line);
  if (sizeIs(line, 24.8, 0.8)) {
    const m = CHAPTER.exec(text);
    if (!m) return null;
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 3; offset++) {
      const next = peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !sizeIs(next, 24.8, 0.8) || CHAPTER.test(textOf(next))) break;
      parts.push(textOf(next));
      lines++;
    }
    return { t: "chapter", number: m[1] ?? m[2]!, title: parts.join(" "), lines };
  }
  if (sizeIs(line, 17.2)) {
    const m = SECTION.exec(text);
    if (!m) return null;
    let title = m[2]!;
    let lines = 1;
    const next = peek(1);
    if (next && next.pageNumber === line.pageNumber && sizeIs(next, 17.2) && !SECTION.test(textOf(next)) && next.y0 - line.y1 < 8) {
      title = `${title} ${textOf(next)}`;
      lines = 2;
    }
    return { t: "section", level: "SECTION", number: m[1]!, title, lines };
  }
  if (sizeIs(line, 14.3)) {
    const m = SUBSECTION.exec(text);
    return m ? { t: "section", level: "SUBSECTION", number: m[1]!, title: m[2]! } : null;
  }
  if (sizeIs(line, 12, 0.5) && line.x0 <= 106) {
    const m = LABEL.exec(text);
    if (m) {
      const label = `${m[1] === "Denição" ? "Definição" : m[1]} ${m[2]}`;
      return m[1] === "Exemplo" ? { t: "example", number: m[2]!, label } : { t: "block", label, title: label };
    }
    if (PROOF.test(text)) return { t: "block", label: "Prova", title: "Prova" };
  }
  return null;
}

const openerOf = (page: PageModel): boolean => page.lines.some((line) => sizeIs(line, 24.8, 0.8) && /^Cap[ií]tulo\s+1$/.test(textOf(line)));

export const EDO_MEDEIROS: EdoConfig = {
  id: "book-edo-medeiros-v1",
  version: 1,
  label: "Medeiros e Oliveira — Equações Diferenciais Ordinárias (UFPB)",
  description:
    'Equações Diferenciais Ordinárias (Medeiros e Oliveira, UFPB), livro de teoria em PDF de LaTeX com fontes Type 3: capítulos "Capítulo N", seções "N.M", rótulos "Definição/Teorema/Lema N", "Exemplo N" e "Prova.". Sem exercícios nem gabarito. A camada perde a ligatura "fi" e a conta: todo item vai à visão.',
  bookPrompt: 'O documento é o livro de teoria Equações Diferenciais Ordinárias de Medeiros e Oliveira: capítulo (CHAPTER), seção "N.M" (SECTION), teoria rotulada (CONTENT: Definição, Teorema, Lema, Prova) e exemplo (EXAMPLE). Não há exercícios.',
  recognize(line, context) {
    return heading(line, context.peek.bind(context) as Peek);
  },
  isHeading: (line) => heading(line, () => undefined) !== null,
  zones: (pages) =>
    zonesFrom(pages, {
      isOpener: openerOf,
      isBack: (page) => page.lines.some((line) => sizeIs(line, 24.8, 0.8) && /^Bibliogra/.test(textOf(line))),
    }),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (sizeIs(line, 24.8, 0.8) && CHAPTER.test(text)) capitulos++;
        else if (sizeIs(line, 17.2) && SECTION.test(text)) secoes++;
        else if (sizeIs(line, 12, 0.5) && (LABEL.test(text) || PROOF.test(text))) rotulos++;
      }
    }
    return { score: Math.min(1, (capitulos * 4 + secoes * 2 + rotulos) / (paginas * 1.2)), evidence: `${capitulos} capítulos, ${secoes} seções "N.M" e ${rotulos} rótulos "Teorema/Prova" em ${paginas} páginas` };
  },
  paragraph: { gap: null, indent: [1.2, 2.0], afterMath: false },
  extend: { topMargin: 60, bottomMargin: 60 },
  alwaysVision: true,
  theoryOnly: true,
};

export const bookEdoMedeirosV1 = edoProfile(EDO_MEDEIROS);
