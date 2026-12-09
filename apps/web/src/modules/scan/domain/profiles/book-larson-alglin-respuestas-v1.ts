import type { CaptureProfile } from "../capture-profile";
import { answerItems, bookLarsonCalculoRespuestasV1 } from "./book-larson-calculo-respuestas-v1";
import { decodeLarsonAlglinText, withLarsonSymbols } from "./alglin-sl-kit";
import { algebraPrompts, withoutWatermark } from "./book-larson-alglin-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-alglin-respuestas-v1` — as *Respuestas a los ejercicios impares seleccionados* do fim dos *Fundamentos de
 * Álgebra Lineal* de Larson (apêndice, PDF págs. A7 em diante), na publicação do próprio livro (ADR 0017). É o leitor
 * das respostas do Cálculo (`book-larson-calculo-respuestas-v1`) com as três diferenças da Álgebra: o título do conjunto
 * ("Sección 1.1 (página 10)") é Univers comum de 12 pt sob o "Capítulo N"; o número da resposta nem sempre é negrito
 * (a resposta curta vem inteira num trecho, "1. Lineal"); e as respostas são muitas vezes gráficos, que não saem.
 *
 * A chave é a do livro: o rótulo do conjunto ("1.1"; "1.R") mais o número, em `metadata.answerGroup`.
 */
export const bookLarsonAlglinRespuestasV1: CaptureProfile = {
  ...bookLarsonCalculoRespuestasV1,
  id: "book-larson-alglin-respuestas-v1",
  version: 2,
  decodeSpanText: decodeLarsonAlglinText,
  label: "Larson — Fundamentos de Álgebra Lineal (respostas)",
  description:
    'As "Respuestas a los ejercicios impares seleccionados" do fim dos Fundamentos de Álgebra Lineal de Larson: cada resposta é lida pela chave "conjunto + número" ("1.1", 7) e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let rotulos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.baseline < 50 && /^Respuestas a los ejercicios/i.test(s.text.trim()))) cabecalhos++;
      rotulos += spans.filter((s) => /^Univers/i.test(s.fontName) && /^(?:Secci[oó]n\s+\d+\.\d+|Ejercicios de repaso)/.test(s.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(cabecalhos, paginas) * 2 + Math.min(rotulos, paginas * 2)) / (paginas * 2.5)),
      evidence: `${cabecalhos} páginas com o cabeçalho das respostas e ${rotulos} rótulos "Sección N.M" em ${paginas} páginas`,
    };
  },
  buildItems: (pages) => withLarsonSymbols(algebraPrompts(answerItems(withoutWatermark(pages), { algebra: true }))),
  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas dos ímpares dos Fundamentos de Álgebra Lineal de Larson: cada resposta (ANSWER) leva o conjunto ("Sección 1.1") e o número do exercício.'),
};
