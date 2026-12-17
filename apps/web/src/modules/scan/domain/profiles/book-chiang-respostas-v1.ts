import { alglinAnswersProfile } from "./alglin-answers";

/**
 * `book-chiang-respostas-v1` — as "Respostas a exercícios selecionados" do fim de *Matemática para Economistas* (Chiang e
 * Wainwright): uma coluna por página, uma lista por bloco `Exercício N.M` e uma resposta por número (só alguns problemas têm
 * resposta). Varredura própria (ADR 0017), nas páginas das respostas: a visão lê cada trecho e a aprovação o reparte por lista,
 * número e letra, gravando na Resposta da questão `QUESTION:N.M:número` do próprio livro.
 */
export const bookChiangRespostasV1 = alglinAnswersProfile({
  id: "book-chiang-respostas-v1",
  label: "Chiang — Respostas a exercícios selecionados",
  description: "As respostas selecionadas do fim de Matemática para Economistas (Chiang e Wainwright): cada trecho da página é lido pela visão e repartido por lista (`Exercício N.M`), número e letra.",
  visionPrompt: "chiang-resposta",
  topMargin: 40,
  bottomMargin: 30,
  columns: 1,
  isHeading: (text) => /^Exerc[ií]cio\s+\d{1,2}\s*[.,]\s*\d{1,2}\b/i.test(text),
});
