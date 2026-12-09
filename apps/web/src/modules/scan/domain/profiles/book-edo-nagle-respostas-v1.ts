import { alglinAnswersProfile } from "./alglin-answers";

/**
 * `book-edo-nagle-respostas-v1` — as respostas dos exercícios de número ímpar do *Equações Diferenciais* de Nagle, Saff e Snider
 * (PDF págs. 556–581, duas colunas): cada coluna de página é um bloco lido pela visão (`edo-resposta-nagle`) e repartido pelo código
 * da lista e pelo número (ADR 0017), na questão `QUESTION:<lista>:<número>` do próprio livro. "Problemas de revisão" é a lista `N.RE`.
 */
export const bookEdoNagleRespostasV1 = alglinAnswersProfile({
  id: "book-edo-nagle-respostas-v1",
  label: "Nagle, Saff e Snider — Respostas dos exercícios ímpares",
  description: "As respostas dos exercícios de número ímpar (Apêndice de respostas) de Equações Diferenciais: cada coluna de página é lida pela visão e repartida por lista e número.",
  visionPrompt: "nagreg-resposta-nagle",
  topMargin: 70,
  bottomMargin: 40,
  columns: 2,
  isHeading: (text) => /^(?:Exerc[ií]cios da Se[cç][ãa]o\s+\d+\.\d+,|Problemas de revis[ãa]o,|Exerc[ií]cios [A-Z],|CAP[ÍI]TULO\s+\d+$)/.test(text),
});
