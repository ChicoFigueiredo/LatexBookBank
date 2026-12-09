import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine, TextSpan } from "../page";
import { decodeLarsonAlglinText, withLarsonSymbols } from "./alglin-sl-kit";
import { bookLarsonCalculoV1 } from "./book-larson-calculo-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-alglin-v1` — os *Fundamentos de Álgebra Lineal* de Larson (7ª ed., Cengage, em espanhol), o mesmo
 * autor, a mesma editora e o mesmo PDF digital do *Cálculo* (`book-larson-calculo-v1`): o capítulo é a abertura
 * "Capítulo N" (o número em 72 pt e o título em 36), a seção é "N.M" em Univers, o exemplo é a aba "EJEMPLO N" com o
 * título ao lado (até duas linhas, no meio da altura da aba), o conjunto é "N.M Ejercicios" e o exercício é o número
 * em negrito de uma grade de duas colunas. Quem lê tudo isso é o leitor do Cálculo; este perfil o reaproveita e
 * muda o que a Álgebra tem de diferente:
 *
 * - a **marca d'água** de links (`https://t.me/…`, `www.jamarana.com`) sai da página antes da leitura;
 * - as fontes de matemática perdem os símbolos (o "=" e o "−" somem): `decodeLarsonAlglinText` os lê pelo nome do glifo (a
 *   instrução do grupo, que vem da camada, sai com "con x = 0" em vez de "\fbox{?}"), mas toda conta vai à visão, que lê o recorte do
 *   item com os prompts da Álgebra (`larson-al-item`, `larson-al-texto`), em vez dos do Cálculo;
 * - as respostas dos ímpares do fim (A7 em diante) são de outra varredura, na mesma publicação:
 *   `book-larson-alglin-respuestas-v1`.
 *
 * A chave da questão é a do Cálculo: o rótulo do conjunto ("1.1"; "1.R" nos "Ejercicios de repaso") mais o número.
 */

const WATERMARK = /^https?:\/\/|^https?\s*:|t\.me\/|jamarana|universitarios/i;

/**
 * A página sem a marca d'água: o link em Helvetica de 20 pt cruza a página na diagonal e a camada o cola, na mesma linha,
 * aos trechos do texto do livro ("https://www.jamarana.com2, 1, 1 23. 26"): sai o trecho do link, e não a linha.
 */
export function withoutWatermark(pages: readonly PageModel[]): PageModel[] {
  const isMark = (span: TextSpan): boolean => /Helvetica/i.test(span.fontName) && WATERMARK.test(span.text.trim());
  return pages.map((page) => {
    if (!page.lines.some((line) => line.spans.some(isMark))) return page;
    const lines = page.lines.flatMap((line): TextLine[] => {
      if (!line.spans.some(isMark)) return [line];
      const spans = line.spans.filter((span) => !isMark(span));
      if (spans.length === 0) return [];
      const text = spans
        .map((span, index) => (index > 0 && span.x0 - spans[index - 1]!.x1 > 1 ? ` ${span.text}` : span.text))
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      return [
        {
          ...line,
          spans,
          text,
          x0: Math.min(...spans.map((span) => span.x0)),
          x1: Math.max(...spans.map((span) => span.x1)),
          y0: Math.min(...spans.map((span) => span.y0)),
          y1: Math.max(...spans.map((span) => span.y1)),
        },
      ];
    });
    return { ...page, lines };
  });
}

const PROMPT_OF: Readonly<Record<string, string>> = {
  "larson-item": "larson-al-item",
  "larson-teoria": "larson-al-texto",
  "larson-respuesta": "larson-al-resposta",
};

/** Os prompts da Álgebra no lugar dos do Cálculo. */
export function algebraPrompts(drafts: readonly DraftItem[]): DraftItem[] {
  return drafts.map((draft) => {
    const key = draft.metadata["visionPrompt"];
    const next = typeof key === "string" ? PROMPT_OF[key] : undefined;
    return next === undefined ? draft : { ...draft, metadata: { ...draft.metadata, visionPrompt: next } };
  });
}

export const bookLarsonAlglinV1: CaptureProfile = {
  ...bookLarsonCalculoV1,
  id: "book-larson-alglin-v1",
  version: 2,
  decodeSpanText: decodeLarsonAlglinText,
  label: "Larson — Fundamentos de Álgebra Lineal",
  description:
    'Os Fundamentos de Álgebra Lineal de Larson (7ª ed., Cengage, em espanhol), lidos do PDF digital: capítulos, seções "N.M" com a teoria e os exemplos (aba "EJEMPLO N", com "SOLUCIÓN") como corpo, conjuntos "N.M Ejercicios" e "Ejercicios de repaso", cada exercício numerado uma questão. Prosa da camada; a conta, que a camada perde, vai à visão. As respostas dos ímpares são de outra varredura.',
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let exemplos = 0;
    let marcas = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.baseline < 50 && /Univers/i.test(s.fontName) && /^(?:Cap[ií]tulo\s+\d+|\d+\.\d+)\b/.test(s.text.trim()))) cabecalhos++;
      if (spans.some((s) => /Univers/i.test(s.fontName) && /^EJEMPLO\b/.test(s.text.trim()))) exemplos++;
      if (page.lines.some((line) => WATERMARK.test(line.text))) marcas++;
    }
    return {
      score: Math.min(1, (cabecalhos + exemplos + marcas) / (paginas * 2.4)),
      evidence: `${cabecalhos} cabeçalhos em Univers, ${exemplos} abas "EJEMPLO" e ${marcas} páginas com a marca d'água de links em ${paginas} páginas`,
    };
  },
  buildItems: (pages) => withLarsonSymbols(algebraPrompts(bookLarsonCalculoV1.buildItems!(withoutWatermark(pages)))),
  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento são os Fundamentos de Álgebra Lineal de Larson, em PDF digital, em espanhol: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo "EJEMPLO N" (EXAMPLE), conjunto de exercícios (EXERCISE_GROUP) e exercício numerado (QUESTION).',
    ),
};
