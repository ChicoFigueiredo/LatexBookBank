import type { CaptureProfile } from "../capture-profile";
import { decodeMacroText } from "./anpec-macro-symbols";
import { LAYOUT_2ED, makeAnpecProfiles, type AnpecLayout } from "./book-anpec-estatistica-v1";

/**
 * `book-anpec-macro-v1` e `book-anpec-macro-respostas-v1` — *Questões ANPEC: MacroEconomia* (2ª ed., 2012, Schroeder e outros, Elsevier),
 * PDF digital de InDesign (440 páginas, 482 x 680 pt, a mesma diagramação da 2ª edição de Estatística): o capítulo abre com o número em 90 pt
 * e o título em Swiss 24 pt, "REVISÃO DE CONCEITOS", "PROVA DE <ano>", "Questão N", os itens ⓪ a ④ e "Resolução:" com "(0) Falso.".
 *
 * O que muda em relação à Estatística:
 *
 * - o cabeçalho corrido (o número da página e "ELSEVIER", no alto) é mobília, mas a Myriad **não** é nota de rodapé: é a tabela da
 *   resolução e do quadro de conceitos, e fica no texto;
 * - parte do texto sai da camada como número de glifo (`decodeMacroText`): o ⓪ a ④ em tibetano, a conta em SymbolMT sem Unicode;
 * - o enunciado traz a lista "a) … f)" do próprio exercício ANTES dos itens ⓪ a ④, e só os itens são subquestões (ADR 0025);
 * - a conta é texto e figura: o item que tem símbolo ilegível vai à visão, que lê o recorte (o recorte não leva o "Questão N").
 */
export const LAYOUT_MACRO: AnpecLayout = {
  ...LAYOUT_2ED,
  questionsId: "book-anpec-macro-v1",
  answersId: "book-anpec-macro-respostas-v1",
  label: "Questões ANPEC: MacroEconomia",
  subject: "Macroeconomia",
  description:
    'As provas da ANPEC de Macroeconomia com a teoria e a resolução de cada questão (2ª ed., Elsevier), em PDF digital: o capítulo, a "Revisão de Conceitos", a prova do ano, a questão numerada e cada item (⓪ a ④), que vira subquestão livre. A conta e o gráfico em figura; a resolução é lida pela varredura de respostas.',
  answersDescription:
    'A "Resolução:" de cada questão das provas da ANPEC de Macroeconomia: lida pelo grupo "<ano>.<capítulo>" e pelo número da questão, e gravada, na aprovação, como a Resolução da questão já aprovada (o item "(0) Falso." vira o "a)" da questão); a Resposta fica só com o gabarito oficial (ADR 0025). Rode sobre as mesmas páginas do livro.',
  // A tabela da resolução é Myriad: só o cabeçalho corrido e o "ELSEVIER" são mobília.
  furniture: (span) => span.baseline < 45 || /^ELSEVIER$/.test(span.text.trim()),
  decodeSpanText: decodeMacroText,
  reboxAfterHeading: true,
  firstItemAnywhere: true,
  numericThroughVision: true,
  verdictOpensResolution: true,
  noteFromLayer: true,
  // ADR 0025: a Resposta vem só do gabarito oficial; o texto do livro é Resolução.
  answersAsSolution: true,
};

const macro = makeAnpecProfiles(LAYOUT_MACRO);
export const bookAnpecMacroV1: CaptureProfile = macro.book;
export const bookAnpecMacroRespostasV1: CaptureProfile = macro.answers;
