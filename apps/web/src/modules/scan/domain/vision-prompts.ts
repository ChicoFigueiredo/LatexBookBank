import { algebraItemPrompt, algebraRespuestaPrompt, algebraTeoriaPrompt } from "./profiles/algebra-prompts";
import { geometriaCajaPrompt, geometriaFichaPrompt, geometriaItemPrompt, geometriaTeoriaPrompt } from "./profiles/geometria-prompts";
import { guidorizziFormulaPrompt, guidorizziItemPrompt, guidorizziRespostaPrompt, guidorizziTextoPrompt } from "./profiles/guidorizzi-prompts";
import { elonItemPrompt, elonRespostaPrompt, elonTeoriaPrompt } from "./profiles/elon-prompts";
import { estatItemPrompt, estatRespostaPrompt, estatTeoriaPrompt } from "./profiles/estat-prompts-larson-devore";
import { stewartItemPrompt, stewartRespostaPrompt, stewartTeoriaPrompt } from "./profiles/stewart-prompts";
import { estatPgExemploPrompt, estatPgItemPrompt, estatPgTextoPrompt } from "./profiles/estat-prompts-pinheiro-gujarati";
import { larsonItemPrompt, larsonRespuestaPrompt, larsonTeoriaPrompt } from "./profiles/larson-prompts";
import { estatMrItemPrompt, estatMrRespostaPrompt, estatMrRespostaRossPrompt, estatMrResolucaoPrompt, estatMrTeoriaPrompt } from "./profiles/estat-prompts-morgado-ross";
import { schaumFormulaPrompt, schaumItemPrompt } from "./profiles/schaum-prompts";
import { alglinAnswersPrompt, alglinExamplePrompt, alglinItemPrompt, alglinTextPrompt } from "./profiles/alglin-prompts";
import { aritmeticaCajaPrompt } from "./profiles/aritmetica-caja-prompt";
import { aritmeticaItemPrompt } from "./profiles/aritmetica-item-prompt";
import { aritmeticaTeoriaPrompt } from "./profiles/aritmetica-teoria-prompt";

/**
 * Os prompts de visão que um perfil pode pedir para um item, pelo nome guardado em
 * `metadata.visionPrompt`. O nome, e não o texto, vai no item: são milhares de itens por livro, e o
 * texto do prompt pode melhorar sem regravar a varredura.
 */
const PROMPTS: Readonly<Record<string, (number: string | null) => string>> = {
  "aritmetica-item": aritmeticaItemPrompt,
  // A recaptura aditiva da Aritmética: um pedaço da caixa de exercícios, com vários itens separados pelo número.
  "aritmetica-caja": aritmeticaCajaPrompt,
  // A teoria da Aritmética: o parágrafo, sem número de item nem "R." (versão 3 do perfil).
  "aritmetica-teoria": () => aritmeticaTeoriaPrompt(),
  // A Álgebra: o item de exercício e a fórmula de um trecho de teoria (recorte apertado nela).
  "algebra-item": algebraItemPrompt,
  "algebra-teoria": () => algebraTeoriaPrompt(),
  // As respostas do fim da Álgebra: um número de item e a resposta, curta, que a geometria não leu.
  "algebra-respuesta": algebraRespuestaPrompt,
  // O Cálculo de Stewart: o item, a fórmula da teoria e a resposta do apêndice (português, vírgula decimal).
  // A Análise do Elon Lages Lima (Análise Real e Curso de Análise): o item, o trecho de teoria e a sugestão do fim do livro.
  "elon-item": elonItemPrompt,
  "elon-teoria": () => elonTeoriaPrompt(),
  "elon-resposta": elonRespostaPrompt,
  "stewart-item": stewartItemPrompt,
  "stewart-teoria": () => stewartTeoriaPrompt(),
  "stewart-resposta": stewartRespostaPrompt,
  // A Estatística de Larson e Farber e de Devore: o item, o trecho de teoria/exemplo e a resposta dos ímpares.
  "estat-item": estatItemPrompt,
  "estat-teoria": () => estatTeoriaPrompt(),
  "estat-resposta": estatRespostaPrompt,
  // A Geometría: o trecho de teoria, o item solto (a leitura item a item, para reprocessar um só), a caixa de
  // exercícios inteira — de onde os itens saem separados pelos números — e a ficha do guia, sem respostas.
  // O Guidorizzi (cálculo): o item de exercício, o parágrafo com fórmula no meio, a conta em destaque e as respostas do fim.
  "guidorizzi-item": guidorizziItemPrompt,
  "guidorizzi-texto": () => guidorizziTextoPrompt(),
  "guidorizzi-formula": () => guidorizziFormulaPrompt(),
  "guidorizzi-resposta": () => guidorizziRespostaPrompt(),
  "geometria-item": geometriaItemPrompt,
  "geometria-teoria": () => geometriaTeoriaPrompt(),
  "geometria-caja": geometriaCajaPrompt,
  "geometria-ficha": geometriaFichaPrompt,
  // O Cálculo de Larson: o item, o trecho de teoria/exemplo e a resposta dos ímpares do fim do livro.
  "larson-item": larsonItemPrompt,
  "larson-teoria": () => larsonTeoriaPrompt(),
  "larson-respuesta": larsonRespuestaPrompt,
  // Os livros de estatística (Pinheiro, Gujarati): o exercício (com a resolução, se houver) e o trecho de teoria ou exemplo.
  "estat-pg-item": estatPgItemPrompt,
  "estat-pg-texto": () => estatPgTextoPrompt(),
  "estat-pg-exemplo": () => estatPgExemploPrompt(),
  // Morgado e Ross (escaneados, com camada de OCR): o exercício, o trecho de teoria/exemplo, as respostas do fim e a solução.
  "estat-mr-item": estatMrItemPrompt,
  "estat-mr-teoria": () => estatMrTeoriaPrompt(),
  "estat-mr-resposta": () => estatMrRespostaPrompt(),
  "estat-mr-resposta-ross": () => estatMrRespostaRossPrompt(),
  // As respostas do Ross, com os capítulos que a página traz (o título que abre a página some da camada de OCR).
  "estat-mr-resposta-ross-1-3": () => estatMrRespostaRossPrompt([1, 2, 3]),
  "estat-mr-resposta-ross-4-6": () => estatMrRespostaRossPrompt([4, 5, 6]),
  "estat-mr-resposta-ross-7-9": () => estatMrRespostaRossPrompt([7, 8, 9]),
  "estat-mr-resolucao": estatMrResolucaoPrompt,
  // Os Schaum's Outline de probabilidade e estatística (inglês, ponto decimal): a faixa de fórmula e o item inteiro.
  "schaum-formula": () => schaumFormulaPrompt(),
  "schaum-item": schaumItemPrompt,
  // Os livros-texto de álgebra linear (Anton, Poole em português; Lay em inglês): o exercício, o trecho de teoria ou exemplo e as respostas dos ímpares.
  "alglin-item": (number) => alglinItemPrompt("pt", number),
  "alglin-item-en": (number) => alglinItemPrompt("en", number),
  "alglin-texto": () => alglinTextPrompt("pt"),
  "alglin-texto-en": () => alglinTextPrompt("en"),
  "alglin-exemplo": () => alglinExamplePrompt("pt"),
  "alglin-exemplo-en": () => alglinExamplePrompt("en"),
  "alglin-resposta-anton": () => alglinAnswersPrompt("pt", "A página corre em linhas, com várias respostas na mesma linha; o recorte abre com o título `Conjunto de exercícios N.M (página K)` (vire `Exercícios N.M`), com `Capítulo N Exercícios suplementares (página K)` (vire `Exercícios N.S`) ou com a continuação de uma lista. Depois das respostas da lista pode vir `Verdadeiro/falso N.M`: vire `Exercícios N.MVF` e escreva as letras numa linha só, precedidas de `1.` (`1. (a) Verdadeira (b) Falsa …`). Cada resposta começa pelo número do exercício; as partes `(a)`, `(b)` ficam na mesma linha. Gráficos e figuras não entram."),
  "alglin-resposta-poole": () => alglinAnswersPrompt("pt", "Uma coluna da página: a lista de cada seção abre com `Exercícios N.M`; o fim do capítulo traz `Questões de Revisão` (vire `Exercícios N.RE`, com o N do capítulo) e cada capítulo abre com `Capítulo N`, que NÃO é título de lista: ignore-o. Gráficos e figuras não entram. As respostas dos exercícios são curtas, em várias linhas."),
  "alglin-resposta-lay": () => alglinAnswersPrompt("en", "A column of the page: each list opens with `Section N.M, page K` (write `Exercícios N.M`) or `Chapter N Supplementary Exercises, page K` (write `Exercícios N.S`); a crop that starts without a heading continues the previous list. Graphs and figures are not text: skip them."),
};

export function visionPromptFor(key: unknown, number: string | null): string | undefined {
  return typeof key === "string" ? PROMPTS[key]?.(number) : undefined;
}
