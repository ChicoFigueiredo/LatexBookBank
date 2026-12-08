import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import { answerBlockItem, answerPagesOf } from "./alglin-kit";
import { isAnswersHeading, isOtherHeading } from "./book-steinbruch-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-steinbruch-respostas-v1` — as respostas do fim de cada capítulo de *Introdução à Álgebra Linear* ("1.11.1 —
 * Respostas dos Problemas Propostos", "A.14.1 — Respostas ou roteiros…"), no mesmo PDF escaneado do livro (ADR 0017).
 *
 * O perfil acha sozinho as páginas das respostas — a do título e as seguintes, até o título de outra coisa — e cada
 * **página é um bloco** (`metadata.answerBlock`): a visão a lê inteira em duas colunas (prompt `alglin-resposta-steinbruch`,
 * que escreve `Exercícios N.M` e uma resposta por linha, `número. resposta`, em ordem numérica), e a aprovação
 * (`planAnswerApproval`) a reparte pelo bloco, pelo número e pela letra, gravando na Resposta da questão
 * `QUESTION:<bloco>:<número>` do próprio livro.
 */

/** O bloco de problemas a que o título "1.11.1 — Respostas…" responde: "1.11"; "A.14.1" → "A.14". */
const groupOfHeading = (line: TextLine): string | null => {
  const match = /^(\d{1,2}|[A-Z])\.(\d{1,2})(?:\.\d+)*\s*[—–\-_~]+\s*Respostas\b/u.exec(line.text.trim().normalize("NFC"));
  return match ? `${match[1]}.${Number.parseInt(match[2]!, 10)}` : null;
};

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const inside = answerPagesOf(pages, isAnswersHeading, isOtherHeading);
  let group: string | null = null;
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    if (!inside.has(page.pageNumber) || page.lines.some((line) => /OUTROS LIVROS NA/i.test(line.text))) continue;
    // O título do bloco só aparece na primeira página dele; as seguintes continuam o bloco. Duas respostas na mesma página: a visão lê os títulos.
    const headings = [...new Set(page.lines.map(groupOfHeading).filter((found): found is string => found !== null))];
    if (headings.length > 0) group = headings[0]!;
    const known = headings.length > 1 ? null : group;
    const item = answerBlockItem(page, known === null ? "alglin-resposta-steinbruch" : `alglin-resposta-steinbruch:${known}`);
    if (item) items.push(item);
  }
  return items;
}

export const bookSteinbruchRespostasV1: CaptureProfile = {
  id: "book-steinbruch-respostas-v1",
  version: 4,
  label: "Steinbruch e Winterle — Respostas dos Problemas Propostos",
  documentKind: "BOOK",
  description:
    "As respostas do fim de cada capítulo de Introdução à Álgebra Linear (duas colunas): cada página é lida inteira pela visão, e a aprovação reparte a leitura pelo bloco, pelo problema e pela letra, gravando na Resposta da questão do mesmo livro. Rode sobre o livro todo, na publicação do próprio livro: o perfil acha as páginas.",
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
    semanticPrompt(input, 'O documento são as respostas do fim de cada capítulo de "Introdução à Álgebra Linear": cada bloco (ANSWER) é uma página, repartida depois por bloco e número do problema.'),
};
