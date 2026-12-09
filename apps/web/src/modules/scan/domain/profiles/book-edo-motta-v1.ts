import type { PageModel, TextLine } from "../page";
import { alglinAnswersProfile } from "./alglin-answers";
import { edoProfile, firstSpan, textOf, zonesFrom, type EdoConfig, type EdoTag } from "./edo-kit";

/**
 * `book-edo-motta-v1` — *Equações Diferenciais: Introdução*, de Alexandre Motta (apostila de engenharia, 178 páginas, PDF de
 * Word em Times New Roman, 420×595 pt). O layout comum está em `edo-kit.ts`. A camada de texto da conta é a mais estragada das
 * apostilas (a fração sai em linhas soltas, "∂f∂f" sem a barra): a visão lê o recorte de todo item com conta.
 *
 *     48 pt "N" + 20 pt "TÍTULO"       abertura do capítulo (Times New Roman, negrito)
 *     N.M Título                      seção: negrito de 12 ou 14 pt; "N.M.K Título", subseção
 *     Exemplos: / Exemplo:            o bloco de exemplos da seção (sem número impresso: numerado na ordem); "Exemplo N:" no cap. 5
 *     Exercícios N.M                  lista da seção (negrito de 12 pt); o item é "N." e as partes são "a)", "b)"
 *     Respostas dos Exercícios        fim do livro: "Capítulo N" / "Exercícios N.M" / "N. a) … b) …" (outra varredura)
 *     Referências                     fecha o livro
 *
 * O parágrafo abre com recuo de 54 pt. A chave da questão é o código da lista mais o número: `QUESTION:2.1:5`.
 */

const BOLD = /Bold/i;
const isBold = (line: TextLine): boolean => BOLD.test(firstSpan(line)?.fontName ?? "");
const sizeOf = (line: TextLine): number => firstSpan(line)?.size ?? 0;
const inRange = (line: TextLine, from: number, to: number): boolean => sizeOf(line) >= from && sizeOf(line) <= to;

const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const SUBSECTION = /^(\d{1,2}\.\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const GROUP = /^Exerc[ií]cios\s+(\d{1,2}\.\d{1,2})$/;
const RESOLVED = /^Exerc[ií]cios\s+Resolvidos\s+(\d{1,2}\.\d{1,2})$/;
const EXAMPLES = /^Exemplos?:(?:\s|$)/;
const EXAMPLE_N = /^Exemplo\s+(\d{1,2}):/;
const QUESTION = /^(\d{1,3})\.\s/;
const TITLE_UPPER = /^[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ][A-ZÁÀÂÃÉÊÍÓÔÕÚÇ\s\-–,]+$/;

type Peek = (offset: number) => TextLine | undefined;

const titleCase = (text: string): string => {
  const lower = text.toLowerCase();
  return lower.replace(/(^|\s)(\p{L})/gu, (_match, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`).replace(/\s(De|Da|Do|Das|Dos|E|Em|Com|Para)\b/g, (match) => match.toLowerCase());
};

/** O número do capítulo é o algarismo de 48 pt da mesma página (a camada o põe em outra linha, à direita). */
function chapterNumberOnPage(line: TextLine, pages: readonly PageModel[]): string | null {
  const page = pages.find((candidate) => candidate.pageNumber === line.pageNumber);
  const digit = page?.lines.find((other) => sizeOf(other) >= 40 && /^\d{1,2}$/.test(textOf(other)));
  return digit ? textOf(digit) : null;
}

const isTitleLine = (line: TextLine | undefined): boolean => line !== undefined && isBold(line) && inRange(line, 19, 21) && TITLE_UPPER.test(textOf(line));

function heading(line: TextLine, peek: Peek, pages: readonly PageModel[], previous?: TextLine): EdoTag | null {
  const text = textOf(line);
  if (isTitleLine(line)) {
    // A 2ª e a 3ª linha do título do capítulo não são capítulos: já entraram na âncora da primeira.
    if (previous && previous.pageNumber === line.pageNumber && isTitleLine(previous)) return null;
    const number = chapterNumberOnPage(line, pages);
    if (number === null) return null;
    const parts = [text];
    let lines = 1;
    for (let offset = 1; offset <= 3; offset++) {
      const next = peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !isTitleLine(next)) break;
      parts.push(textOf(next));
      lines++;
    }
    return { t: "chapter", number, title: titleCase(parts.join(" ")), lines };
  }
  if (isBold(line) && inRange(line, 11.5, 14.5)) {
    const resolved = RESOLVED.exec(text);
    if (resolved) return { t: "group", code: `${resolved[1]}R`, title: "Exercícios Resolvidos" };
    const group = GROUP.exec(text);
    if (group) return { t: "group", code: group[1]!, title: `Exercícios ${group[1]}` };
    const sub = SUBSECTION.exec(text);
    if (sub) return { t: "section", level: "SUBSECTION", number: sub[1]!, title: sub[2]! };
    const section = SECTION.exec(text);
    if (section) return { t: "section", level: "SECTION", number: section[1]!, title: section[2]! };
    const example = EXAMPLE_N.exec(text);
    if (example) return { t: "example", number: example[1]!, label: `Exemplo ${example[1]}` };
  }
  if (inRange(line, 11.5, 12.6) && EXAMPLES.test(text) && text.length <= 12) return { t: "example", number: null, label: text.replace(/:$/, "") };
  return null;
}

const isOpener = (page: PageModel): boolean => page.lines.some((line) => isBold(line) && inRange(line, 19, 21) && TITLE_UPPER.test(textOf(line)) && chapterNumberOnPage(line, [page]) === "1");

export const MOTTA: EdoConfig = {
  id: "book-edo-motta-v1",
  version: 1,
  label: "Motta — Equações Diferenciais: Introdução",
  description:
    'Equações Diferenciais: Introdução (Alexandre Motta), PDF de Word em Times New Roman: capítulos com o algarismo de 48 pt e o título em caixa alta de 20 pt, seções "N.M" em negrito, blocos "Exemplos:", listas "Exercícios N.M" e respostas no fim. A conta a camada perde por inteiro: a visão lê o recorte.',
  bookPrompt: 'O documento é a apostila de Equações Diferenciais: Introdução de Alexandre Motta: capítulo (CHAPTER), seção "N.M" (SECTION), bloco "Exemplos:" (EXAMPLE), lista "Exercícios N.M" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  recognize(line, context) {
    const tag = heading(line, context.peek.bind(context) as Peek, context.doc.pages, context.peek(-1));
    if (tag) return tag;
    const group = context.open.some((element) => element.kind === "EXERCISE_GROUP");
    const m = QUESTION.exec(textOf(line));
    if (group && m && !isBold(line) && inRange(line, 11.5, 12.8)) return { t: "question", n: Number.parseInt(m[1]!, 10) };
    return null;
  },
  isHeading: (line) => heading(line, () => undefined, []) !== null,
  zones: (pages) =>
    zonesFrom(pages, {
      isOpener,
      isAnswers: (page) => page.lines.some((line) => isBold(line) && inRange(line, 13, 15) && /^Respostas dos Exerc[ií]cios$/.test(textOf(line))),
      isBack: (page) => page.lines.some((line) => isBold(line) && inRange(line, 13, 15) && /^Refer[êe]ncias$/.test(textOf(line))),
    }),
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (isBold(line) && inRange(line, 19, 21) && TITLE_UPPER.test(text)) capitulos++;
        else if (isBold(line) && inRange(line, 11.5, 14.5) && SECTION.test(text)) secoes++;
        if (isBold(line) && GROUP.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (capitulos * 4 + secoes * 2 + listas * 3) / (paginas * 1.2)), evidence: `${capitulos} aberturas, ${secoes} seções "N.M" e ${listas} listas "Exercícios N.M" em ${paginas} páginas` };
  },
  // O parágrafo abre com recuo de 54 pt (4,5 corpos); a entrelinha é quase dupla, então o vão não vale.
  paragraph: { gap: null, indent: [3.4, 5.6], afterMath: false },
  extend: { topMargin: 45, bottomMargin: 45 },
  // O cabeçalho corrente de página quase em branco ("Equações Diferenciais – Capítulo 2") que a mobília não pegou.
  tidy: (drafts) => drafts.filter((draft) => !/^[^\n]{0,40}\s[–-]\s*Cap[ií]tulo\s+\d$/.test(draft.text.trim())),
};

export const bookEdoMottaV1 = edoProfile(MOTTA);

/** As respostas do fim ("Respostas dos Exercícios", pp. 168–177): uma coluna, "Exercícios N.M" abre a lista, a visão lê a página. */
export const bookEdoMottaRespostasV1 = alglinAnswersProfile({
  id: "book-edo-motta-respostas-v1",
  label: "Motta — respostas dos exercícios",
  description: 'As "Respostas dos Exercícios" do fim da apostila de Alexandre Motta: uma lista por "Exercícios N.M", uma resposta por número, lida pela visão e repartida pela aprovação (ADR 0017).',
  visionPrompt: "apostilas-resposta-motta",
  topMargin: 55,
  bottomMargin: 45,
  columns: 1,
  isHeading: (text) => /^Exerc[ií]cios\s+\d{1,2}\.\d{1,2}\s*$/.test(text),
});
