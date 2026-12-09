import type { PageModel, TextLine } from "../page";
import { edoProfile, firstSpan, textOf, zonesFrom, type EdoConfig, type EdoTag } from "./edo-kit";

/**
 * `book-edo-yartey-v1` — *Equações Diferenciais* (MATB97, Licenciatura em Matemática, UFBA), de Joseph N. A. Yartey e Simone S.
 * Ribeiro, 176 páginas, PDF de LaTeX (Palatino, a matemática em `Px*`; A4). O layout comum está em `edo-kit.ts`.
 *
 *     UNIDADE N / TÍTULO EM CAIXA ALTA   abertura da unidade (o "capítulo"): Palatino-Bold de 20,7 pt e de 24,8 pt
 *     Aula N.M / Título                  a aula (a "seção"): "Aula 1.1" em 20,7 pt e o título em 24,8 pt, em até três linhas
 *     N.M.K Título                       subseção: Palatino-Bold de 14,3 pt
 *     N.M.K Exercícios                   a lista da aula (14,3 pt), ou "N.M.K.L Exercícios" (12 pt) dentro de uma aplicação
 *     Definição / Exemplo / Teorema N.M.K.   rótulo em negrito de 10,9 pt, numerado pela aula; o exemplo traz a "Solução:"
 *     Bibliografia                       fecha o livro
 *
 * A chave da questão é o código da lista mais o número: `QUESTION:1.1.7:5`; as subquestões são "(a)", "(b)". O livro não tem
 * gabarito (algumas questões trazem "Resp:" na própria linha, que fica no enunciado).
 */

const BOLD = /^(?:[A-Z]{6}\+)?Palatino-Bold/;
const isBold = (line: TextLine): boolean => BOLD.test(firstSpan(line)?.fontName ?? "");
const sizeIs = (line: TextLine, size: number, tolerance = 0.6): boolean => Math.abs((firstSpan(line)?.size ?? 0) - size) <= tolerance;

const UNIT = /^UNIDADE\s+(\d{1,2})$/;
const AULA = /^Aula\s+(\d{1,2}\.\d{1,2})$/;
const SUBSECTION = /^(\d{1,2}\.\d{1,2}\.\d{1,2})\s+(?!Exerc)(\S.*)$/;
const GROUP = /^(\d{1,2}\.\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)\s+Exerc[ií]cios$/;
const LABEL = /^(Defini[çc][ãa]o|Exemplo|Observa[çc][ãa]o|Teorema|Proposi[çc][ãa]o|Lema|Corol[áa]rio)(?:\s+(\d{1,2}\.\d{1,2}\.\d{1,2}))?(?:\s*\([^)]*\))?\s*\.(?:\s|$)/;
const QUESTION = /^(\d{1,3})\.(?:\s|$)/;

type Peek = (offset: number) => TextLine | undefined;

/** As linhas seguintes da mesma página em `size` (o título da unidade e da aula passa de uma linha). */
function titleLines(line: TextLine, peek: Peek, size: number, max: number): { title: string; lines: number } {
  const parts: string[] = [];
  for (let offset = 1; offset <= max; offset++) {
    const next = peek(offset);
    if (!next || next.pageNumber !== line.pageNumber || !sizeIs(next, size, 0.8) || !isBold(next)) break;
    parts.push(textOf(next));
  }
  return { title: parts.join(" "), lines: 1 + parts.length };
}

function heading(line: TextLine, peek: Peek): EdoTag | null {
  if (!isBold(line)) return null;
  const text = textOf(line);
  if (sizeIs(line, 20.7, 0.8)) {
    const unit = UNIT.exec(text);
    if (unit) return { t: "chapter", number: unit[1]!, ...titleLines(line, peek, 24.8, 4) };
    const aula = AULA.exec(text);
    if (aula) return { t: "section", level: "SECTION", number: aula[1]!, ...titleLines(line, peek, 24.8, 3) };
    return null;
  }
  if (sizeIs(line, 14.3)) {
    const group = GROUP.exec(text);
    if (group) return { t: "group", code: group[1]!, title: "Exercícios" };
    const sub = SUBSECTION.exec(text);
    if (sub) return { t: "section", level: "SUBSECTION", number: sub[1]!, title: sub[2]! };
    return null;
  }
  if (sizeIs(line, 12, 0.5)) {
    const group = GROUP.exec(text);
    if (group) return { t: "group", code: group[1]!, title: "Exercícios" };
    return null;
  }
  if (sizeIs(line, 10.9, 0.5)) {
    const m = LABEL.exec(text);
    if (!m) return null;
    const label = m[2] ? `${m[1]} ${m[2]}` : m[1]!;
    return m[1] === "Exemplo" && m[2] ? { t: "example", number: m[2], label } : { t: "block", label, title: label };
  }
  return null;
}

export const EDO_YARTEY: EdoConfig = {
  id: "book-edo-yartey-v1",
  version: 1,
  label: "Yartey e Ribeiro — Equações Diferenciais (UFBA)",
  description:
    'Equações Diferenciais (Yartey e Ribeiro, UFBA/MATB97), PDF de LaTeX em Palatino: unidades "UNIDADE N", aulas "Aula N.M" com título em 24,8 pt, subseções "N.M.K", rótulos "Definição/Exemplo/Teorema N.M.K." e listas "N.M.K Exercícios". A conta (fração, derivada, integral) a camada perde: a visão lê o recorte. Sem gabarito.',
  bookPrompt: 'O documento é a apostila de Equações Diferenciais de Yartey e Ribeiro (UFBA): unidade (CHAPTER), aula "Aula N.M" (SECTION), exemplo e definição (EXAMPLE, CONTENT), lista "N.M.K Exercícios" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  recognize(line, context) {
    const tag = heading(line, context.peek.bind(context) as Peek);
    if (tag) return tag;
    const group = context.open.some((element) => element.kind === "EXERCISE_GROUP");
    const m = QUESTION.exec(textOf(line));
    if (group && m && !isBold(line) && sizeIs(line, 10.9, 0.5)) return { t: "question", n: Number.parseInt(m[1]!, 10) };
    return null;
  },
  isHeading: (line) => heading(line, () => undefined) !== null,
  zones: (pages: readonly PageModel[]) =>
    zonesFrom(pages, {
      isOpener: (page) => page.lines.some((line) => isBold(line) && sizeIs(line, 20.7, 0.8) && /^UNIDADE\s+1$/.test(textOf(line))),
      isBack: (page) => page.lines.some((line) => isBold(line) && sizeIs(line, 24.8, 0.8) && /^Bibliografia$/.test(textOf(line))),
    }),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let unidades = 0;
    let aulas = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (!isBold(line)) continue;
        const text = textOf(line);
        if (sizeIs(line, 20.7, 0.8) && UNIT.test(text)) unidades++;
        else if (sizeIs(line, 20.7, 0.8) && AULA.test(text)) aulas++;
        else if (sizeIs(line, 10.9, 0.5) && LABEL.test(text)) rotulos++;
      }
    }
    return { score: Math.min(1, (unidades * 4 + aulas * 4 + rotulos) / (paginas * 1.2)), evidence: `${unidades} unidades, ${aulas} aulas "Aula N.M" e ${rotulos} rótulos "Definição/Exemplo N.M.K." em ${paginas} páginas` };
  },
  // O texto é de entrelinha quase dupla: o parágrafo abre pelo recuo da primeira linha.
  paragraph: { gap: null, indent: [0.9, 2.6], afterMath: true },
  extend: { topMargin: 60, bottomMargin: 60 },
};

export const bookEdoYarteyV1 = edoProfile(EDO_YARTEY);
