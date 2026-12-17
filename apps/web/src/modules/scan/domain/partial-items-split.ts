import { findMarkers, letterOf, prepare, segmentsOf, type Marker } from "@modules/questions/domain/subquestion-markers";
import type { SplitInput, SubquestionDecision } from "@modules/questions/domain/subquestion-split";

/**
 * O pedaço de questão das *Questões ANPEC* (ADR 0025): a ANPEC divide a questão por assunto, e o livro a imprime em pedaços, um por capítulo,
 * cada um com só os itens daquele assunto — "(2) Senhoriagem…" e "(3) Quando o Banco Central…", ou um item solto, "(4) …". Os itens
 * continuam a ser subquestões livres, com a letra do número do item (⓪ = a … ④ = e).
 *
 * O divisor de subquestões só enxerga uma lista que **começa no "a)"**, em sequência e sem letra repetida; o pedaço com "c)" e "e)", o
 * "d)" sozinho e o enunciado que traz o próprio "a) … f)" (ou que abre com um "a)" perdido) passavam por texto de enunciado ou por dúvida,
 * e o item ficava dentro do pai. Aqui as letras dos ITENS do scan (que o perfil leu do PDF, pelo marcador ⓪ a ④) dizem onde cada
 * subquestão abre no enunciado: cada letra vale na **última** ocorrência antes da letra seguinte (a lista dos itens vem depois de qualquer
 * lista do enunciado); o que vem antes do primeiro fica no pai e cada item vai até o seguinte.
 *
 * `null` quando alguma letra dos itens não está no texto (o divisor segue com a decisão dele, que vai à revisão).
 */
export function partialItemsSplit(input: SplitInput, itemLetters: readonly string[]): SubquestionDecision | null {
  if (itemLetters.length === 0) return null;
  const prepared = prepare(input.statementLatex);
  const wanted = [...new Set(itemLetters)].sort();
  const text = prepared.text;
  // Marcador no começo de linha, ou colado ao fim de uma frase ("…julgue as afirmativas: a) O crescimento…").
  const usable = (marker: Marker): boolean => marker.kind === "letter" && (marker.lineStart || /[:.;?]\s+$/.test(text.slice(Math.max(0, marker.start - 4), marker.start)));
  const markers = findMarkers(prepared).filter(usable);
  const picked: Marker[] = [];
  let limit = text.length;
  for (const letter of [...wanted].reverse()) {
    const marker = [...markers].reverse().find((candidate) => letterOf(candidate) === letter && candidate.start < limit);
    if (marker === undefined) return null;
    picked.unshift(marker);
    limit = marker.start;
  }
  const { intro, segments } = segmentsOf(text, picked);
  // O "a)" perdido que abre o enunciado ("a) Considere o modelo…") não é rótulo de subquestão: sai do pai.
  const lead = intro.trim().replace(new RegExp(`^\\(?${wanted[0]}\\)\\s+`), "");
  return {
    kind: "split",
    statementLatex: lead,
    parts: segments.map((segment) => ({ originalLabel: segment.marker.label, statementLatex: segment.raw.trim(), bound: false })),
    answerLatex: input.answerLatex,
    solutionLatex: input.solutionLatex,
  };
}
