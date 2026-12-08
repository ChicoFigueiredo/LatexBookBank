/**
 * Os prompts de visão dos livros escaneados de Estatística (Morgado e Ross; `estat-kit-morgado-ross.ts`).
 *
 * A camada de OCR acerta as palavras e erra a matemática, e a visão lê o item inteiro: o recorte traz o texto em
 * português com a conta no meio. O prompt pede o texto como está, com toda expressão entre `$` — conjunto,
 * probabilidade, número binomial, fatorial, somatório, integral. O número é decimal brasileiro.
 */

const NOTATION =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável ou conjunto (`$n$`, `$A$`): probabilidade (`$P(A \\cap B)$`, `$P\\{X = 1\\}$`), complementar (`$A^c$`), união e interseção (`$A \\cup B$`), conjunto vazio (`$\\emptyset$`), fatorial (`$n!$`), número binomial (`$\\binom{n}{p}$`), combinação (`$C_{n}^{p}$`, `$C_{n,p}$`), arranjo (`$A_{n,p}$`), fração (`$\\frac{a}{b}$`), potência, índice, raiz, somatório, integral e valor esperado (`$E[X]$`).";

const COMMON = [
  "Mantenha o português do enunciado, os acentos, os números e a pontuação como estão impressos (vírgula decimal, espaço ou ponto de milhar).",
  "Gráficos, figuras, diagramas de Venn, árvores, tabelas de pontos e legendas NÃO são texto: não os descreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício ou o problema: o número, o enunciado e as letras `a)`, `b)`, só o que está no recorte. */
export function estatMrItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de análise combinatória e probabilidade, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso. Cada letra (\`a)\`, \`b)\`, \`(a)\`) começa uma linha.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema ou o exemplo, com a fórmula no meio da frase. */
export function estatMrTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de análise combinatória e probabilidade, em português: prosa com fórmula no meio da frase, um teorema, uma definição, um exemplo resolvido ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque, com várias linhas, vira uma linha por linha.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do livro, uma página por vez. O livro numera por seção (Morgado, "Seção 2.1") ou por
 * capítulo (Ross, "Capítulo 3"); o modelo escreve o bloco como `Exercícios N.M`, e cada resposta numa linha
 * `número. resposta`, com as partes `a)`, `b)`. Quem separa o que é de quem são o número e a letra.
 */
export function estatMrRespostaPrompt(): string {
  return [
    "A imagem é uma página de RESPOSTAS dos exercícios de um livro de análise combinatória e probabilidade, em português. As respostas vêm em blocos, um por seção (`Seção 2.1`); cada resposta é um número seguido de parêntese (`1)`, `2)`), com partes `a)`, `b)`, e várias respostas correm na mesma linha separadas por ponto e vírgula. Uma resposta pode continuar da página anterior, sem número.",
    "Transcreva TUDO o que está na página, em LaTeX, na ordem, mas REFORMATADO assim: cada bloco abre com uma linha `Exercícios N.M` (`Seção 2.1` vira `Exercícios 2.1`), e CADA resposta fica numa linha própria que começa com o número e um PONTO, não parêntese: `1. 15600`, `2. 9765625`, `6. a) 3864; b) 1567`. As partes `a)`, `b)` ficam na mesma linha da resposta. Nunca ponha duas respostas numeradas na mesma linha. Se a página (ou o alto dela) não tem título de seção, ela continua a seção da página anterior: comece direto pelas respostas, SEM inventar linha `Exercícios`. Só escreva `Exercícios N.M` quando o título `Seção N.M` aparece de fato na imagem. Não escreva `Seção`, `Capítulo` nem `Respostas`: só `Exercícios N.M` e as respostas.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** A solução (o caminho, não só o resultado) de UM exercício, no fim do livro. */
export function estatMrResolucaoPrompt(number: string | null): string {
  const which = number === null ? "a solução numerada que começa no alto do recorte" : `a solução do exercício ${number}`;
  return [
    "A imagem é o recorte da SOLUÇÃO de UM exercício de um livro de análise combinatória e probabilidade, em português. Nas bordas podem aparecer pedaços de soluções vizinhas: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, sem o número do exercício. As partes \`a)\`, \`b)\` começam uma linha cada; uma conta em destaque fica numa linha própria.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do Ross ("Respostas para Problemas Selecionados"): uma lista por capítulo, `CAPÍTULO 3`, e depois
 * `1. 1/13  2. 1/16; 1/15; 1/14  5. 6/91`, vários itens por linha. O bloco do capítulo N é o dos problemas, `N.1`.
 */
export function estatMrRespostaRossPrompt(chapters: readonly number[] = []): string {
  // A camada de OCR perde o título em negrito que abre a página ("CAPÍTULO 7"), e a visão o omite quando é a primeira linha:
  // o perfil sabe quais capítulos cada página traz, e o diz aqui.
  const known = chapters.length === 0 ? [] : [`ATENÇÃO: esta página traz as listas dos capítulos ${chapters.join(", ")}, nessa ordem. Escreva, na ordem, as linhas ${chapters.map((chapter) => `\`Exercícios ${chapter}.1\``).join(", ")}, cada uma antes das respostas do seu capítulo, inclusive a primeira, que abre a página. O capítulo muda quando a numeração dos problemas recomeça em 1 ou em outro número menor.`];
  return [
    "A imagem é uma página das RESPOSTAS dos problemas selecionados de um livro de probabilidade, em português. As respostas vêm em listas, uma por capítulo, cada uma aberta por `CAPÍTULO N`; dentro dela, os números dos problemas (`1.`, `2.`, `5.`) seguidos da resposta, vários por linha. Uma resposta pode ter vários valores separados por ponto e vírgula (`1/16; 1/15; 1/14`). Uma lista pode continuar da página anterior, sem o título do capítulo.",
    "Transcreva TUDO o que está na página, em LaTeX, na ordem. Cada título `CAPÍTULO N` (em negrito, mesmo no alto da página, mesmo que haja vários na mesma página) vira uma linha `Exercícios N.1` (o `CAPÍTULO 3` vira `Exercícios 3.1`, o `CAPÍTULO 7` vira `Exercícios 7.1`); não omita nenhum, nem o primeiro da página, e use o número impresso do capítulo. Cada resposta fica numa linha própria, no formato `número. resposta`. Se o alto da página não tem título `CAPÍTULO N`, ela continua a lista da página anterior: comece direto pelas respostas, sem inventar linha `Exercícios`. Não escreva `Capítulo` nem `Respostas`: só `Exercícios N.1` e as respostas. Frações vão como `$\\frac{1}{13}$`, e um número como `0,339` fica como está impresso, com a vírgula.",
    ...known,
    NOTATION,
    ...COMMON,
  ].join(" ");
}
