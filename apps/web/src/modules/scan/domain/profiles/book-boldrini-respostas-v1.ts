import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import { stripAccents } from "../text";
import { measureStyle, relativeSize } from "../typography";
import { answerBlockItem, answerPagesOf } from "./alglin-kit";
import { isAnswersHeading, zonesOf } from "./book-boldrini-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-boldrini-respostas-v1` — as respostas do fim de cada capítulo de *Álgebra Linear* (Boldrini e outros): a seção "N.m
 * RESPOSTAS", com um bloco "N.m.1 Respostas de N.k" para cada lista de exercícios, no mesmo PDF escaneado do livro (ADR 0017).
 *
 * O perfil acha sozinho as páginas — a do título "Respostas" e as seguintes, até a abertura do próximo capítulo (o título em
 * corpo grande) ou a bibliografia — e cada **página é um bloco** (`metadata.answerBlock`): a visão a lê inteira (prompt
 * `alglin-resposta-boldrini`, que escreve `Exercícios N.k` e uma resposta por linha, `número. resposta`, e deixa de fora
 * as "Leituras Sugeridas e Referências"), e a aprovação (`planAnswerApproval`) a reparte pelo bloco, pelo número e pela
 * letra, gravando na Resposta da questão `QUESTION:<bloco>:<número>` do próprio livro.
 */

const BACK = /^(BIBLIOGRAFIA|[IÍ]NDICE REMISSIVO)/iu;

/** Os blocos de exercícios a que os títulos "1.7.1 Respostas de 1.4" da página respondem: ["1.4", "1.6"]. */
const groupsOf = (page: PageModel): string[] =>
  page.lines
    .map((line) => /^[^\p{L}\d]{0,3}(\d{1,2})\.\s?(\d{1,2})(?:\.\s?\d{1,2})?\s+Respostas\b(?:\s+de\s+(\d{1,2})\s*\.\s*(\d{1,2})\b)?/iu.exec(line.text.trim().normalize("NFC")))
    .filter((match): match is RegExpExecArray => match !== null && !/^\d{1,2}\.\s?\d{1,2}\s+RESPOSTAS\s*$/iu.test(match[0]!.trim()))
    // "1.7.1 Respostas de 1.4" responde ao 1.4; "2.6.1 Respostas" (sem "de"), ao bloco 2.6 que o número abre.
    .map((match) => (match[3] !== undefined ? `${Number.parseInt(match[3], 10)}.${Number.parseInt(match[4]!, 10)}` : `${Number.parseInt(match[1]!, 10)}.${Number.parseInt(match[2]!, 10)}`));

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const style = measureStyle(pages.flatMap((page) => page.lines));
  const isBackMatter = (line: TextLine) => BACK.test(stripAccents(line.text.trim()));
  // O título do próximo capítulo: maiúsculas em corpo grande, sem número na frente.
  const isCloser = (line: TextLine) => {
    const text = line.text.trim().normalize("NFC");
    const letters = text.replace(/[^\p{L}]/gu, "");
    return isBackMatter(line) || (relativeSize(line, style) >= 1.5 && !/^\d/.test(text) && letters.length >= 3 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length >= 0.7);
  };
  // O sumário também lista "1.7 RESPOSTAS": só vale a partir do texto (a zona que não é a abertura).
  const start = zonesOf(pages).find((zone) => zone.skip !== true)?.from ?? 0;
  const inside = answerPagesOf(pages.filter((page) => page.pageNumber >= start), isAnswersHeading, isCloser);
  let last: string | null = null;
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    if (!inside.has(page.pageNumber) || page.lines.some((line) => isBackMatter(line) && relativeSize(line, style) >= 1.3)) continue;
    const groups = groupsOf(page);
    // Uma página sem título de bloco continua o da anterior: o prompt carrega o número para a visão abrir com "Exercícios N.J".
    const continued = groups.length === 0 ? last : null;
    if (groups.length > 0) last = groups[groups.length - 1]!;
    const item = answerBlockItem(page, continued === null ? "alglin-resposta-boldrini" : `alglin-resposta-boldrini:${continued}`);
    if (item) items.push(item);
  }
  return items;
}

export const bookBoldriniRespostasV1: CaptureProfile = {
  id: "book-boldrini-respostas-v1",
  version: 3,
  label: "Boldrini e outros — Respostas dos exercícios",
  documentKind: "BOOK",
  description:
    'As respostas do fim de cada capítulo de Álgebra Linear (Boldrini e outros): cada página é lida inteira pela visão, e a aprovação reparte a leitura pelo bloco ("Respostas de 1.4"), pelo exercício e pela letra, gravando na Resposta da questão do mesmo livro. Rode sobre o livro todo, na publicação do próprio livro: o perfil acha as páginas.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const blocos = sample.reduce((sum, page) => sum + page.lines.filter((line) => isAnswersHeading(line)).length, 0);
    return { score: Math.min(0.5, blocos / paginas), evidence: `${blocos} títulos "Respostas" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de cada capítulo de "Álgebra Linear" (Boldrini): cada bloco (ANSWER) é uma página, repartida depois por bloco e número do exercício.'),
};
