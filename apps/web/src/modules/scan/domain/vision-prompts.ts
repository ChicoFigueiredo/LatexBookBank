import { algebraItemPrompt, algebraRespuestaPrompt, algebraTeoriaPrompt } from "./profiles/algebra-prompts";
import { geometriaCajaPrompt, geometriaFichaPrompt, geometriaItemPrompt, geometriaTeoriaPrompt } from "./profiles/geometria-prompts";
import { guidorizziFormulaPrompt, guidorizziItemPrompt, guidorizziRespostaPrompt, guidorizziTextoPrompt } from "./profiles/guidorizzi-prompts";
import { alglinItemContPrompt, alglinItemPrompt, alglinTeoriaPrompt, elonItemPrompt, elonRespostaPrompt, elonTeoriaPrompt } from "./profiles/elon-prompts";
import { estatItemPrompt, estatRespostaPrompt, estatTeoriaPrompt } from "./profiles/estat-prompts-larson-devore";
import { stewartItemPrompt, stewartRespostaPrompt, stewartTeoriaPrompt } from "./profiles/stewart-prompts";
import { estatPgExemploPrompt, estatPgItemPrompt, estatPgTextoPrompt } from "./profiles/estat-prompts-pinheiro-gujarati";
import { estatSwItemPrompt, estatSwTextPrompt } from "./profiles/estat-prompts-stock-watson";
import { larsonItemPrompt, larsonRespuestaPrompt, larsonTeoriaPrompt } from "./profiles/larson-prompts";
import { fianiItemPrompt, fianiRespostaPrompt, fianiTeoriaPrompt } from "./profiles/fiani-prompts";
import { estatMrItemPrompt, estatMrRespostaPrompt, estatMrRespostaRossPrompt, estatMrResolucaoPrompt, estatMrTeoriaPrompt } from "./profiles/estat-prompts-morgado-ross";
import { CHIANG_ANSWERS_HINT, chiangExemploPrompt, chiangItemPrompt, chiangTeoriaPrompt } from "./profiles/chiang-prompts";
import { alglinItemPrompt as alglinEscanItemPrompt, alglinRespostaBoldriniPrompt, alglinRespostaSteinbruchPrompt, alglinTeoriaPrompt as alglinEscanTeoriaPrompt } from "./profiles/alglin-prompts";
import { larsonAlItemPrompt, larsonAlRespuestaPrompt, larsonAlTextoPrompt, schaumAlItemPrompt, schaumAlRespostaPrompt, schaumAlResolvidoPrompt, schaumAlTextoPrompt } from "./profiles/alglin-sl-prompts";
import { anpecImagemItemPrompt, anpecImagemRespostaPrompt } from "./profiles/anpec-imagem-prompts";
import { hillItemPrompt, hillRespostaPrompt, maddalaItemPrompt } from "./profiles/hill-prompts";
import { alglinEnItemPrompt, alglinEnRespostaPrompt, alglinEnTeoriaPrompt } from "./profiles/alglin-en-prompts";
import { schaumFormulaPrompt, schaumItemPrompt } from "./profiles/schaum-prompts";
import { edoItemPrompt, edoRespostaPrompt, edoResolvidoPrompt, edoTextoPrompt } from "./profiles/edo-prompts";
import { alglinExemploPrompt as alglinTeoExemploPrompt, alglinItemPrompt as alglinTeoItemPrompt, alglinRespostaPrompt as alglinTeoRespostaPrompt, alglinTeoriaPrompt as alglinTeoTeoriaPrompt } from "./profiles/alglin-teo-prompts";
import { ramalhoExemploPrompt, ramalhoItemPrompt, ramalhoRespostaPrompt, ramalhoTeoriaPrompt } from "./profiles/ramalho-prompts";
import { edoAnswersPrompt as boyceAnswersPrompt, edoExamplePrompt as boyceExamplePrompt, edoItemPrompt as boyceItemPrompt, edoTextPrompt as boyceTextPrompt } from "./profiles/boyce-prompts";
import { alglinAnswersPrompt as alglinTxAnswersPrompt, alglinExamplePrompt as alglinTxExamplePrompt, alglinItemPrompt as alglinTxItemPrompt, alglinTextPrompt as alglinTxTextPrompt } from "./profiles/alglin-tx-prompts";
import { fisExemploPrompt, fisItemPrompt, fisRespostaPrompt, fisTeoriaPrompt } from "./profiles/halliday-pt-prompts";
import { hallidayEnExemploPrompt, hallidayEnItemPrompt, hallidayEnRespostaPrompt, hallidayEnTeoriaPrompt } from "./profiles/halliday-en-prompts";
import { nagregAnswersPrompt, nagregExamplePrompt, nagregItemPrompt, nagregResolutionPrompt, nagregTextPrompt } from "./profiles/nagreg-prompts";
import { youngResolucaoPrompt } from "./profiles/young-solutions-prompts";
import { edoescItemPrompt, edoescRespostaPrompt, edoescTeoriaPrompt } from "./profiles/edoesc-prompts";
import { feynmanEquacaoPrompt, feynmanItemPrompt, feynmanRespostaPrompt, feynmanTeoriaPrompt } from "./profiles/feynman-prompts";
import { apostilasExemploPrompt, apostilasItemPrompt, apostilasRespostaPrompt, apostilasTextoPrompt } from "./profiles/apostilas-prompts";
import { youngExemploPrompt, youngItemPrompt, youngRespostaPrompt, youngTeoriaPrompt } from "./profiles/young-prompts";
import { toledoItemPrompt, toledoRespostaPrompt, toledoTeoriaPrompt } from "./profiles/toledo-prompts";
import { aritmeticaCajaPrompt } from "./profiles/aritmetica-caja-prompt";
import { aritmeticaItemPrompt } from "./profiles/aritmetica-item-prompt";
import { aritmeticaTeoriaPrompt } from "./profiles/aritmetica-teoria-prompt";

/**
 * Os prompts de visão que um perfil pode pedir para um item, pelo nome guardado em
 * `metadata.visionPrompt`. O nome, e não o texto, vai no item: são milhares de itens por livro, e o
 * texto do prompt pode melhorar sem regravar a varredura.
 */
const PROMPTS: Readonly<Record<string, (number: string | null) => string>> = {
  // O manual de soluções de Young e Freedman (física, inglês): a resolução de um exercício, com unidades e vetores.
  "young-solutions-resolucao": youngResolucaoPrompt,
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
  // A Álgebra Linear e a Geometria Analítica do Elon: o item e o trecho de teoria, com matrizes.
  "alglin-item": alglinItemPrompt,
  "alglin-item-cont": alglinItemContPrompt,
  "alglin-teoria": () => alglinTeoriaPrompt(),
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
  // Introduction to Econometrics (Stock e Watson, inglês): o exercício e o trecho de texto, caixa ou tabela de resultados.
  "estat-sw-item": estatSwItemPrompt,
  "estat-sw-text": () => estatSwTextPrompt(),
  // Morgado e Ross (escaneados, com camada de OCR): o exercício, o trecho de teoria/exemplo, as respostas do fim e a solução.
  "fiani-item": fianiItemPrompt,
  "fiani-teoria": () => fianiTeoriaPrompt(),
  "fiani-resposta": fianiRespostaPrompt,
  "estat-mr-item": estatMrItemPrompt,
  "estat-mr-teoria": () => estatMrTeoriaPrompt(),
  "estat-mr-resposta": () => estatMrRespostaPrompt(),
  "estat-mr-resposta-ross": () => estatMrRespostaRossPrompt(),
  // As respostas do Ross, com os capítulos que a página traz (o título que abre a página some da camada de OCR).
  "estat-mr-resposta-ross-1-3": () => estatMrRespostaRossPrompt([1, 2, 3]),
  "estat-mr-resposta-ross-4-6": () => estatMrRespostaRossPrompt([4, 5, 6]),
  "estat-mr-resposta-ross-7-9": () => estatMrRespostaRossPrompt([7, 8, 9]),
  "estat-mr-resolucao": estatMrResolucaoPrompt,
  // Os livros de Álgebra Linear escaneados sem camada de texto (Boldrini, Steinbruch): o exercício, o trecho de teoria e as respostas.
  "alglin-escan-item": alglinEscanItemPrompt,
  "alglin-escan-teoria": () => alglinEscanTeoriaPrompt(),
  "alglin-resposta-boldrini": (group) => alglinRespostaBoldriniPrompt(group),
  "alglin-resposta-steinbruch": (group) => alglinRespostaSteinbruchPrompt(group),
  // As Equações Diferenciais escaneadas (Zill e Cullen, Figueiredo e Neves): o exercício, o trecho de teoria/exemplo e as respostas do fim.
  "edoesc-item": edoescItemPrompt,
  "edoesc-teoria": () => edoescTeoriaPrompt(),
  "edoesc-resposta": (group) => edoescRespostaPrompt(group),
  // Os Schaum's Outline de probabilidade e estatística (inglês, ponto decimal): a faixa de fórmula e o item inteiro.
  "schaum-formula": () => schaumFormulaPrompt(),
  "schaum-item": schaumItemPrompt,
  // Equações Diferenciais: o Schaum de Bronson e Costa (inglês): o problema, o resolvido (com a palavra SOLUTION), o trecho de teoria e a resposta do fim.
  "edo-item": edoItemPrompt,
  "edo-resolvido": edoResolvidoPrompt,
  "edo-texto": () => edoTextoPrompt(),
  "edo-resposta": edoRespostaPrompt,
  // A Álgebra Linear: o Schaum (Lipschutz e Lipson, em português) e o Fundamentos de Larson (em espanhol).
  "schaum-al-item": schaumAlItemPrompt,
  "schaum-al-resolvido": schaumAlResolvidoPrompt,
  "schaum-al-texto": () => schaumAlTextoPrompt(),
  "schaum-al-resposta": schaumAlRespostaPrompt,
  "larson-al-item": larsonAlItemPrompt,
  "larson-al-texto": () => larsonAlTextoPrompt(),
  "larson-al-resposta": larsonAlRespuestaPrompt,
  // Matemática ANPEC, só imagem: o exercício e a página de respostas do Simon & Blume, do Ávila (pt) e do Hadley.
  "simon-item": (number) => anpecImagemItemPrompt("en", "mathematics for economists (calculus, linear algebra, optimization)", number),
  "simon-resposta": () => anpecImagemRespostaPrompt("en", "mathematics for economists", "`8.1`, `8.5`, `10.12`: chapter.number, sometimes with the part `c)` after it"),
  "avila-item": (number) => anpecImagemItemPrompt("pt", "cálculo diferencial e integral", number),
  "avila-resposta": () => anpecImagemRespostaPrompt("pt", "cálculo diferencial e integral", "`1.`, `2.`, `12.`: o número do exercício da seção, com as partes `a)`, `b)`"),
  "hadley-item": (number) => anpecImagemItemPrompt("en", "linear algebra", number),
  "hadley-resposta": () => anpecImagemRespostaPrompt("en", "linear algebra", "`7-55`, `7-56`: chapter-number"),
  // Econometria escaneada em inglês (Hill, Griffiths e Lim): o exercício, com o número da margem, e as respostas do Apêndice D.
  "hill-item": hillItemPrompt,
  "maddala-item": maddalaItemPrompt,
  "hill-resposta": () => hillRespostaPrompt(),
  // Álgebra Linear em inglês, escaneada (Strang e Lang): o exercício, o trecho de teoria/exemplo e as respostas do fim.
  "alglin-en-item": alglinEnItemPrompt,
  "alglin-en-teoria": () => alglinEnTeoriaPrompt(),
  "alglin-en-resposta": () => alglinEnRespostaPrompt(),
  // A Álgebra Linear em inglês (Friedberg, Meyer, Axler): o exercício, o trecho de teoria, o exemplo e a resposta do fim do livro.
  "alglin-teo-item": alglinTeoItemPrompt,
  "alglin-teo-teoria": () => alglinTeoTeoriaPrompt(),
  "alglin-teo-exemplo": () => alglinTeoExemploPrompt(),
  "alglin-teo-resposta": alglinTeoRespostaPrompt,
  // Física em inglês (Halliday, Resnick e Walker): o problema, o parágrafo de teoria, o Sample Problem e a resposta do fim do livro.
  "halliday-en-item": hallidayEnItemPrompt,
  "halliday-en-teoria": () => hallidayEnTeoriaPrompt(),
  "halliday-en-exemplo": () => hallidayEnExemploPrompt(),
  "halliday-en-resposta": hallidayEnRespostaPrompt,
  // Os livros-texto de álgebra linear (Anton, Poole em português; Lay em inglês): o exercício, o trecho de teoria ou exemplo e as respostas dos ímpares.
  "alglin-tx-item": (number) => alglinTxItemPrompt("pt", number),
  "alglin-tx-item-en": (number) => alglinTxItemPrompt("en", number),
  "alglin-tx-texto": () => alglinTxTextPrompt("pt"),
  "alglin-tx-texto-en": () => alglinTxTextPrompt("en"),
  "alglin-tx-exemplo": () => alglinTxExamplePrompt("pt"),
  "alglin-tx-exemplo-en": () => alglinTxExamplePrompt("en"),
  // Os Fundamentos da Física (Ramalho, Nicolau e Toledo): o exercício, o trecho de teoria, o exemplo resolvido e a resposta do fim.
  "ramalho-item": ramalhoItemPrompt,
  "ramalho-teoria": () => ramalhoTeoriaPrompt(),
  "ramalho-exemplo": () => ramalhoExemploPrompt(),
  "ramalho-resposta": ramalhoRespostaPrompt,
  "alglin-resposta-anton": () => alglinTxAnswersPrompt("pt", "A página corre em linhas, com várias respostas na mesma linha; o recorte abre com o título `Conjunto de exercícios N.M (página K)` (vire `Exercícios N.M`), com `Capítulo N Exercícios suplementares (página K)` (vire `Exercícios N.S`) ou com a continuação de uma lista. Depois das respostas da lista pode vir `Verdadeiro/falso N.M`: vire `Exercícios N.MVF` e escreva as letras numa linha só, precedidas de `1.` (`1. (a) Verdadeira (b) Falsa …`). Cada resposta começa pelo número do exercício; as partes `(a)`, `(b)` ficam na mesma linha. Gráficos e figuras não entram."),
  "alglin-resposta-poole": () => alglinTxAnswersPrompt("pt", "Uma coluna da página: a lista de cada seção abre com `Exercícios N.M`; o fim do capítulo traz `Questões de Revisão` (vire `Exercícios N.RE`, com o N do capítulo) e cada capítulo abre com `Capítulo N`, que NÃO é título de lista: ignore-o. Gráficos e figuras não entram. As respostas dos exercícios são curtas, em várias linhas."),
  // Equações Diferenciais (Nagle, Saff e Snider; Reginaldo J. Santos).
  "nagreg-item": nagregItemPrompt,
  "nagreg-texto": () => nagregTextPrompt(),
  "nagreg-exemplo": () => nagregExamplePrompt(),
  "nagreg-resolucao": (group) => nagregResolutionPrompt(group),
  "nagreg-resposta-nagle": () => nagregAnswersPrompt("Uma coluna da página: a lista de cada seção abre com `Exercícios da Seção N.M, página K`; `Problemas de revisão, página K` vira a linha `Exercícios 0.RE` (o capítulo é o da lista anterior); a lista `Exercícios A, página K` (apêndice) e as respostas dela NÃO entram: pule tudo até o próximo título. As respostas são curtas (uma palavra, uma fórmula, `Sim`, `Não`, ou uma EDO), várias por linha no livro, e algumas são legendas de gráfico, que não entram."),
  // Feynman (Lições de Física e Dicas de Física): o trecho de teoria, a equação em destaque, o exercício e as respostas do fim.
  "feynman-teoria": () => feynmanTeoriaPrompt(),
  "feynman-equacao": () => feynmanEquacaoPrompt(),
  "feynman-item": feynmanItemPrompt,
  "feynman-resposta": () => feynmanRespostaPrompt(),
  // Equações Diferenciais (Boyce e DiPrima): o problema, o trecho de teoria, o exemplo e as respostas do fim ("boyce-resposta:dica" leva a dica do bloco).
  "boyce-item": boyceItemPrompt,
  "boyce-texto": () => boyceTextPrompt(),
  "boyce-exemplo": () => boyceExamplePrompt(),
  "boyce-resposta": (hint) => boyceAnswersPrompt(hint === null || hint === "" || /^\d+$/.test(hint) ? null : hint),
  "alglin-resposta-lay": () => alglinTxAnswersPrompt("en", "A column of the page: each list opens with `Section N.M, page K` (write `Exercícios N.M`) or `Chapter N Supplementary Exercises, page K` (write `Exercícios N.S`); a crop that starts without a heading continues the previous list. Graphs and figures are not text: skip them."),
  // Física escaneada em português (Halliday): o problema ou a pergunta, o trecho de teoria, o exemplo e as respostas do fim do volume.
  "halliday-pt-item": fisItemPrompt,
  "halliday-pt-teoria": () => fisTeoriaPrompt(),
  "halliday-pt-exemplo": () => fisExemploPrompt(),
  "halliday-pt-resposta": () => fisRespostaPrompt(),
  // As apostilas de Equações Diferenciais: o exercício, o trecho de teoria, o exemplo e as respostas do fim.
  "apostilas-item": apostilasItemPrompt,
  "apostilas-texto": () => apostilasTextoPrompt(),
  "apostilas-exemplo": () => apostilasExemploPrompt(),
  "apostilas-resposta-patricia": () => apostilasRespostaPrompt("O capítulo 10 da apostila: cada lista abre com `Exercícios N.M` (por exemplo `Exercícios 3.11`), e as respostas vêm numeradas `1.`, `2.`, com as partes `a.`, `b.` (escreva `a)`, `b)`). Pode haver gráficos, que não entram."),
  "apostilas-resposta-motta": () => apostilasRespostaPrompt("O fim da apostila (`Respostas dos Exercícios`): `Capítulo N` e `Exercícios N.M` abrem os blocos (escreva só `Exercícios N.M`), e as respostas vêm numeradas `1.`, `3.`, `5.`, com as partes `a)`, `b)`. `Capítulo N` NÃO é título de lista: ignore-o."),
  // Física (Young e Freedman): o exercício, o trecho de teoria, o exemplo e as respostas dos ímpares do fim.
  "young-item": youngItemPrompt,
  "young-teoria": () => youngTeoriaPrompt(),
  "young-exemplo": () => youngExemploPrompt(),
  "young-resposta": () => youngRespostaPrompt(),
  // A Estatística Básica de Toledo e Ovalle (escaneada): o exercício (o argumento é o código impresso), o trecho de teoria/exemplo e as respostas do fim do capítulo.
  "toledo-item": toledoItemPrompt,
  "toledo-teoria": () => toledoTeoriaPrompt(),
  "toledo-resposta": (group) => toledoRespostaPrompt(group),
  "chiang-item": chiangItemPrompt,
  "chiang-teoria": () => chiangTeoriaPrompt(),
  "chiang-exemplo": () => chiangExemploPrompt(),
  "chiang-resposta": () => alglinTxAnswersPrompt("pt", CHIANG_ANSWERS_HINT),
};

export function visionPromptFor(key: unknown, number: string | null): string | undefined {
  if (typeof key !== "string") return undefined;
  // "nome:argumento": o argumento vai no lugar do número (o bloco de respostas do Steinbruch: "alglin-resposta-steinbruch:1.11").
  const colon = key.indexOf(":");
  return colon < 0 ? PROMPTS[key]?.(number) : PROMPTS[key.slice(0, colon)]?.(key.slice(colon + 1));
}
