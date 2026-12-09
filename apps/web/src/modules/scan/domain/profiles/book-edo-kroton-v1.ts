import type { PageModel, TextLine } from "../page";
import { edoProfile, firstSpan, textOf, zonesFrom, type EdoConfig, type EdoTag } from "./edo-kit";

/**
 * `book-edo-kroton-v1` — os livros didáticos da Kroton (Unidade ▸ Seção), em fontes Museo: *Cálculo Diferencial e Integral III*
 * (Bueno et al., 239 páginas, 482×680 pt) e *Cálculo Diferencial e Integral IV* (220 páginas, 383×581 pt). O layout comum está
 * em `edo-kit.ts`. As duas apostilas trazem a mesma estrutura, mudam só os tamanhos (o título da seção tem 28 ou 22,6 pt).
 *
 *     Unidade N + título (MuseoSans-500)   abertura do capítulo (MuseoSans-900 de 16 a 20 pt)
 *     Seção N.M + título (MuseoSans-700)   seção; o título vem nas linhas seguintes de 13 a 16 pt
 *     Convite ao estudo / Diálogo aberto / Não pode faltar     rótulos de 12 pt: abrem o texto
 *     Assimile / Lembre-se / Reflita       caixas de 10 pt (teoria)
 *     Exemplificando / Faça você mesmo / Sem medo de errar / Avançando na prática      exemplos
 *     Faça valer a pena                    lista de exercícios da seção: "N." em MuseoSans-900, alternativas a) a e)
 *     Pesquise mais / Referências          fora do escopo (leitura sugerida e bibliografia)
 *
 * Os livros não trazem gabarito. A camada de texto é boa na prosa e ruim na conta (o PDF é de Word): o que tem conta vai à visão.
 */

const nameOf = (line: TextLine): string => firstSpan(line)?.fontName ?? "";
const sizeOf = (line: TextLine): number => firstSpan(line)?.size ?? 0;
const isFont = (line: TextLine, pattern: RegExp): boolean => pattern.test(nameOf(line));

const BOLD = /MuseoSans-700/;
const HEAVY = /MuseoSans-900/;
const MEDIUM = /MuseoSans-500/;

const UNIT = /^Unidade\s+(\d{1,2})$/;
const SECTION = /^Se[çc][ãa]o\s+(\d{1,2}\.\d{1,2})$/;
const QUESTION = /^(\d{1,3})\.\s/;
const CARD = new Set(["Assimile", "Lembre-se", "Reflita"]);
const SPINE = new Set(["Convite ao estudo", "Diálogo aberto", "Não pode faltar"]);
const SOLVED = new Set(["Sem medo de errar", "Avançando na prática"]);

type Peek = (offset: number) => TextLine | undefined;

function heading(line: TextLine, peek: Peek, currentSection: () => string): EdoTag | null {
  const text = textOf(line);
  const size = sizeOf(line);
  if (isFont(line, HEAVY) && size >= 15 && size <= 21) {
    const m = UNIT.exec(text);
    if (m) {
      const parts: string[] = [];
      for (let offset = 1; offset <= 3; offset++) {
        const next = peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || !isFont(next, MEDIUM) || sizeOf(next) < 20) break;
        parts.push(textOf(next));
      }
      return { t: "chapter", number: m[1]!, title: parts.join(" ") || `Unidade ${m[1]}`, lines: 1 + parts.length };
    }
  }
  if (isFont(line, BOLD)) {
    if (size >= 20 && size <= 30) {
      const m = SECTION.exec(text);
      if (m) {
        const parts: string[] = [];
        for (let offset = 1; offset <= 3; offset++) {
          const next = peek(offset);
          if (!next || next.pageNumber !== line.pageNumber || !isFont(next, BOLD) || sizeOf(next) < 12.5 || sizeOf(next) > 18) break;
          parts.push(textOf(next));
        }
        return { t: "section", level: "SECTION", number: m[1]!, title: parts.join(" "), lines: 1 + parts.length };
      }
      if (text === "Referências") return { t: "drop" };
    }
    if (size >= 11.5 && size <= 12.6) {
      if (/^Faça valer a pena!?$/.test(text)) return { t: "group", code: currentSection(), title: "Faça valer a pena" };
      if (SPINE.has(text)) return { t: "block", label: text, title: text };
      if (SOLVED.has(text)) return { t: "example", number: null, label: text };
    }
    if (size >= 9.4 && size <= 10.6) {
      if (CARD.has(text)) return { t: "block", label: text, title: text };
      if (text === "Exemplificando") return { t: "example", number: null, label: text };
      if (text === "Faça você mesmo") return { t: "example", number: null, label: text };
      if (text === "Pesquise mais") return { t: "drop" };
    }
  }
  // O subtítulo do texto ("Vetores", "Produto escalar entre vetores"): uma linha curta em MuseoSans-500 de 10 pt.
  if (isFont(line, MEDIUM) && size >= 9.4 && size <= 10.6 && text.length >= 4 && text.length <= 70 && !/[.:;]$/.test(text) && line.mathRatio < 0.2) return { t: "block", label: text, title: text };
  return null;
}

const sectionNumberFrom = (context: { readonly open: readonly { readonly kind: string; readonly number: string | null }[] }): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";

export const EDO_KROTON: EdoConfig = {
  id: "book-edo-kroton-v1",
  version: 1,
  label: "Kroton — Cálculo Diferencial e Integral (Unidade ▸ Seção)",
  description:
    'Livros didáticos da Kroton em fontes Museo (Cálculo Diferencial e Integral III e IV): "Unidade N" (capítulo), "Seção N.M", caixas Assimile/Lembre-se/Reflita, exemplos (Exemplificando, Sem medo de errar, Avançando na prática, Faça você mesmo) e a lista "Faça valer a pena" com alternativas a) a e). Sem gabarito.',
  bookPrompt:
    'O documento é um livro didático da Kroton: unidade (CHAPTER), seção "N.M" (SECTION), teoria e caixas (CONTENT), exemplos e situações-problema (EXAMPLE), lista "Faça valer a pena" (EXERCISE_GROUP) e exercício "N." com alternativas a) a e) (QUESTION).',
  recognize(line, context) {
    const tag = heading(line, context.peek.bind(context) as Peek, () => sectionNumberFrom(context));
    if (tag) return tag;
    const group = context.open.some((element) => element.kind === "EXERCISE_GROUP");
    const m = QUESTION.exec(textOf(line));
    if (group && m && isFont(line, HEAVY) && sizeOf(line) >= 8.5 && sizeOf(line) <= 11.6) return { t: "question", n: Number.parseInt(m[1]!, 10) };
    return null;
  },
  isHeading: (line) => heading(line, () => undefined, () => "0.0") !== null,
  zones: (pages) =>
    zonesFrom(pages, {
      isOpener: (page: PageModel) => page.lines.some((line) => isFont(line, HEAVY) && sizeOf(line) >= 15 && sizeOf(line) <= 21 && /^Unidade\s+1$/.test(textOf(line))),
    }),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let unidades = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (isFont(line, HEAVY) && sizeOf(line) >= 15 && UNIT.test(text)) unidades++;
        else if (isFont(line, BOLD) && sizeOf(line) >= 20 && SECTION.test(text)) secoes++;
        else if (isFont(line, BOLD) && /^Faça valer a pena!?$/.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (unidades * 6 + secoes * 5 + listas * 3) / (paginas * 0.5)), evidence: `${unidades} unidades, ${secoes} seções e ${listas} listas "Faça valer a pena" em ${paginas} páginas` };
  },
  // A entrelinha é de 13 pt para o corpo de 10 pt e o parágrafo novo abre 21 pt abaixo (2 corpos).
  paragraph: { gap: 1.75, indent: null, afterMath: true, body: [8.8, 10.8] },
  extend: { topMargin: 55, bottomMargin: 45 },
  // A bibliografia da unidade vive numa página própria, que abre com o título "Referências" de 28 pt.
  tidy: (drafts, pages) => {
    const referencias = new Set(
      pages.filter((page) => page.lines.some((line) => isFont(line, BOLD) && sizeOf(line) >= 20 && textOf(line) === "Referências")).map((page) => page.pageNumber),
    );
    return drafts.filter((draft) => !(draft.kind === "CONTENT" && referencias.has(draft.pageNumber)));
  },
};

export const bookEdoKrotonV1 = edoProfile(EDO_KROTON);
