import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { answerBlockItem } from "./alglin-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-halliday-fundamentos-respostas-v1` — "Respostas dos Testes e das Perguntas e Problemas Ímpares", no fim de cada volume de
 * *Fundamentos de Física* (Halliday e Resnick), no mesmo PDF escaneado do volume (ADR 0017).
 *
 * Cada capítulo abre com `CAPÍTULO N` e tem até três listas em parágrafo corrido, só com os números ímpares (os testes, todos):
 * `T` (testes), `P` (perguntas) e `PR` (problemas). O perfil acha sozinho as páginas das respostas — da que traz o título
 * "Problemas Ímpares" até a página antes do índice — e **cada página é um bloco** (`metadata.answerBlock`): a visão a lê inteira
 * (prompt `halliday-pt-resposta`, que escreve `Exercícios 5.T`, `Exercícios 5.P` e `Exercícios 5`, uma resposta por linha, `número. resposta`),
 * e a aprovação (`planAnswerApproval`) a reparte e grava na Resposta da questão `QUESTION:<lista>:<número>` do próprio volume:
 *
 *   T  → grupo `5.T`   (testes do capítulo 5)       PR → grupo `5`   (problemas)       P → grupo `5.P` (perguntas)
 *
 * Os rótulos dos grupos do perfil `book-halliday-fundamentos-v1` são esses mesmos códigos.
 */

/** Quantas respostas numeradas ("17. ") a página tem: a de índice remissivo e a de apêndice quase não têm. */
const numbered = (page: PageModel): number => page.lines.filter((line) => /(?:^|\s)\d{1,3}\.\s+\S/.test(line.text)).length;

const isTitle = (page: PageModel): boolean =>
  page.lines.some((line) => /^Problemas\s+[ÍIil]mpares$/i.test(line.text.normalize("NFC").replace(/\s+/g, " ").trim()) || /^dos Testes e das Perguntas e$/i.test(line.text.normalize("NFC").trim()));

/** As páginas das respostas: a do título e as seguintes, enquanto houver respostas numeradas (o índice vem depois). */
export function answerPagesOfVolume(pages: readonly PageModel[]): ReadonlySet<number> {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  // O título aparece também no sumário, no começo do volume: vale o último, que é o das respostas.
  const start = sorted.filter((page) => isTitle(page) && page.pageNumber > sorted.length * 0.6).at(0);
  const inside = new Set<number>();
  if (!start) return inside;
  for (const page of sorted) {
    if (page.pageNumber < start.pageNumber) continue;
    if (page.pageNumber > start.pageNumber && numbered(page) < 4) break;
    inside.add(page.pageNumber);
  }
  return inside;
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const inside = answerPagesOfVolume(pages);
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    if (!inside.has(page.pageNumber)) continue;
    const item = answerBlockItem(page, "halliday-pt-resposta");
    if (item) items.push(item);
  }
  return items;
}

export const bookHallidayFundamentosRespostasV1: CaptureProfile = {
  id: "book-halliday-fundamentos-respostas-v1",
  version: 1,
  label: "Halliday e Resnick — Respostas dos Testes e das Perguntas e Problemas Ímpares",
  documentKind: "BOOK",
  description:
    "As respostas do fim de cada volume de Fundamentos de Física (duas colunas, listas T, P e PR por capítulo): cada página é lida inteira pela visão, e a aprovação reparte a leitura pela lista e pelo número, gravando na Resposta da questão do mesmo volume. Rode sobre o volume todo: o perfil acha as páginas.",
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const titulos = sample.filter(isTitle).length;
    return { score: Math.min(0.5, titulos / paginas), evidence: `${titulos} títulos de respostas em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de um volume de "Fundamentos de Física": cada bloco (ANSWER) é uma página, repartida depois por lista (T, P, PR) e número.'),
};
