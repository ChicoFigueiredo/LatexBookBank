/**
 * Os prompts de visão da *Estatística Básica* de Toledo e Ovalle (2ª ed.), escaneada (150 dpi) com uma camada de OCR que
 * perdeu os acentos e erra a conta: a imagem é a fonte do texto, e o recorte traz português com fórmula, tabela e gráfico.
 *
 * Número é decimal brasileiro (vírgula), com espaço como separador de milhar. A classe de uma distribuição de frequências
 * vem impressa como `10 ⊢ 20` (fechada à esquerda e aberta à direita): `$10 \vdash 20$`.
 */

const NOTATION =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável (`$x$`, `$n$`): média `$\\bar{x}$`, somatório `$\\sum_{i=1}^{n} x_i f_i$`, fração `$\\frac{a}{b}$`, raiz, potência, índice, desvio-padrão `$s$`, variância `$s^2$`, coeficiente `$r_{XY}$`. A classe `10 ⊢ 20` (barra e traço) é `$10 \\vdash 20$`. A palavra `Fórmula` e o número da fórmula `(11)` ficam como texto.";

const TABLES =
  "Uma TABELA impressa (com título `TABELA 2.8`, cabeçalho e linhas) vira um ambiente `tabular` em LaTeX, com o título da tabela antes dele como texto: uma coluna por coluna impressa, uma linha por linha impressa, `\\hline` nas réguas, o cabeçalho na primeira linha, a linha de total (`TOTAL`, `Σ`) por último. Copie cada número exatamente como está impresso, com a vírgula decimal. A coluna de contagem com os risquinhos (`|||| ||`) vira o número de risquinhos.";

const COMMON = [
  "Mantenha o português do texto, os acentos (o livro usa a grafia antiga: `freqüência`, `qüinqüênio`), os números e a pontuação como estão impressos.",
  "GRÁFICOS (histograma, polígono, barras, setores, curvas), figuras e desenhos NÃO são texto e NÃO são tabela: não os descreva nem os desenhe; escreva só o texto impresso fora do desenho (título, `GRÁFICO 3.2`, fonte, enunciado). Se o item depende de um gráfico, transcreva só o texto dele.",
  "A folha é escaneada e o texto do VERSO pode aparecer fraco, cinza ou espelhado por transparência: ignore-o. O número da página e o cabeçalho corrido não fazem parte do texto.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Nunca comente a imagem nem o recorte. Responda apenas com a transcrição, sem cercas de código.",
];

/**
 * O exercício (ou a parte `N.M.K` dele): o número impresso (`2.5.`, `2.5.1.`, `12.`), o enunciado, os dados e as letras.
 * Quando o exercício traz a solução ou a resposta impressa, a solução vem depois da palavra `Solução` sozinha numa linha,
 * e a resposta (`RESP.:`, `Respostas:`) num parágrafo que começa por `R.`.
 */
export function toledoItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de estatística, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso. Cada alternativa (\`a.\`, \`b)\`) e cada letra começa uma linha.`,
    "Se o recorte traz a palavra `Solução` (em itálico), escreva-a SOZINHA numa linha, e o que vem depois dela segue em linhas próprias. Se traz a resposta impressa (`RESP.:` ou `Respostas:`), escreva-a no fim, num parágrafo que começa por `R.` (por exemplo `R. $r_{XY} = -0,711$`; `R. a) 3,30; b) 1,60`).",
    TABLES,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o exemplo (com `Solução`), a conta em destaque e a tabela. */
export function toledoTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de estatística, em português: prosa com fórmula no meio da frase, uma definição, uma fórmula numerada, uma tabela, um exemplo resolvido (`Exemplo 3:` e `Solução:`) ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque, com várias linhas, vira uma linha por linha. A palavra `Solução` (em itálico) fica SOZINHA numa linha. Um quadro com uma fórmula fica como `$$ … $$`; se houver um número impresso ao lado dela, copie-o em `\\tag{…}`; sem número impresso, não use `\\tag`.",
    TABLES,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do capítulo (uma página por vez): o rótulo impresso de cada resposta (`2.5.1.`, `4.4.`, `12.`) abre uma
 * linha; o texto segue como está. O que reparte por exercício e por grupo é o código (`toledoAnswers`), não a leitura.
 */
export function toledoRespostaPrompt(group: string | null): string {
  const known = group === null || group === "auto" ? "Os rótulos são `N.M.` e `N.M.K.` (`2.5.1.`, `4.4.`), em que N é o capítulo." : `Os rótulos são só o número do exercício (\`1.\`, \`12.\`): a lista é a \`${group}\`.`;
  return [
    "A imagem é uma página de RESPOSTAS, SOLUÇÕES ou RESOLUÇÕES dos exercícios (ou dos testes) de um livro de estatística, em português: cada resposta abre com o rótulo do exercício e pode ser um número, uma lista (`3,30; 1,60; 2,67`), uma letra (`c`), uma expressão ou um desenvolvimento com contas.",
    known,
    "Transcreva TUDO o que está na página, em LaTeX, na ordem, e CADA resposta numa linha própria que abre com o rótulo impresso e um espaço (`2.5.1. 6`, `4.4.1. 1,705 m`, `12. a) 3,3; b) 1,6`); o desenvolvimento de uma resolução segue nas linhas seguintes, sem rótulo. Copie os rótulos exatamente como estão impressos, sem renumerar nem inventar. NÃO escreva o título da página (`RESPOSTAS DOS EXERCÍCIOS PROPOSTOS`), o cabeçalho corrente nem o número da página.",
    "Uma página que abre sem rótulo continua a resposta da página anterior: comece direto pelo texto.",
    TABLES,
    NOTATION,
    ...COMMON,
  ].join(" ");
}
