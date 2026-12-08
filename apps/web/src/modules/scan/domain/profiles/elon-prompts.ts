/**
 * Os prompts de visão dos livros de Análise do Elon Lages Lima (`book-elon-analise-v1`).
 *
 * O PDF é digital: a camada de texto traz o texto e a maior parte da conta certos, e a visão só entra onde a
 * geometria não explicou a faixa (somatório e união com limites, parêntese alto, chave, matriz). O recorte vem apertado
 * no item. O livro é em português, com ponto final nas frases e as letras em itálico de matemática.
 */

const COMMON = [
  "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Figuras e gráficos NÃO são texto: não os descreva.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O item de um exercício: o número, o enunciado em português e as expressões, só o que está no recorte. */
export function elonItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de Análise Matemática (Análise na Reta), em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX. Escreva entre \`$\` toda expressão: conjunto (\`\\{x \\in \\mathbb{R};\\ x > 0\\}\`), sequência (\`(x_n)\`), limite (\`\\lim_{n \\to \\infty} x_n\`), união e interseção (\`\\bigcup_{n=1}^{\\infty}\`), somatório (\`\\sum_{n=1}^{\\infty}\`), integral (\`\\int_a^b\`), função (\`f: X \\to \\mathbb{R}\`), valor absoluto, fração e igualdade.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso, e mantenha as partes "(a)", "(b)" como estão.`,
    "Mantenha o texto em português, com os acentos como estão impressos.",
    ...COMMON,
  ].join(" ");
}

/** A fórmula (ou o parágrafo com fórmula) de um trecho de teoria: o recorte já vem apertado nela. */
export function elonTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de um trecho de um livro de Análise Matemática (Análise na Reta), em português: um parágrafo, um enunciado de teorema ou uma linha de conta em destaque. O rótulo em negrito (\"Teorema 3.\", \"Exemplo 2.\", \"Demonstração:\") faz parte do texto.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX. Escreva entre `$` toda expressão, conjunto, sequência, limite, união, interseção, somatório, integral, índice, expoente e igualdade (como `$\\lim_{n \\to \\infty} x_n = a$` e `$A = \\bigcup_{\\lambda \\in L} A_\\lambda$`).",
    "Uma conta em destaque, sozinha numa linha, fica entre `\\[` e `\\]`.",
    ...COMMON,
  ].join(" ");
}

/** A sugestão ou resposta de um item, nas páginas do fim do livro: curta, só o que está no recorte. */
export function elonRespostaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da SUGESTÃO ou RESPOSTA de UM exercício, do capítulo \"Sugestões e Respostas\" de um livro de Análise Matemática, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE o item${number === null ? "" : ` ${number}`}, em LaTeX, sem o rótulo "p.q." do começo. Escreva entre \`$\` toda expressão: conjunto, sequência, limite, união, interseção, somatório, integral, função, índice, expoente, fração e igualdade.`,
    "Mantenha o texto em português, com os acentos como estão impressos.",
    ...COMMON,
  ].join(" ");
}

// ─── Álgebra Linear e Geometria Analítica do Elon (`book-elon-algebra-linear-v1`, `book-elon-geometria-analitica-v1`) ───

const ALGLIN_COMMON = [
  "Matrizes: escreva `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}` quando a matriz tem colchetes, `\\begin{pmatrix}…\\end{pmatrix}` quando tem parênteses e `\\begin{vmatrix}…\\end{vmatrix}` quando tem barras (determinante), com uma linha da matriz por linha do LaTeX, na ordem impressa.",
  "Use `\\mathbf{a}` SÓ para a letra que está impressa em negrito (as matrizes a, b, c); a letra em itálico comum (vetores u, v, w e números) fica sem `\\mathbf`. Transformação linear (`T: E \\to F`), núcleo (`\\ker T`), produto interno (`\\langle u, v\\rangle`), norma (`|v|`), soma direta (`F_1 \\oplus F_2`), transposta (`A^T`), somatório e determinante saem como estão impressos.",
  'Não use Markdown: nada de `**negrito**` nem `*itálico*`. O rótulo em negrito ("Exemplo 1.1.") e as palavras em itálico (um termo que está sendo definido) são texto comum, fora do `$`.',
];

/** O exercício de Álgebra Linear ou de Geometria Analítica: o número, o enunciado em português, as partes (a), (b) e as matrizes. */
export function alglinItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de Álgebra Linear ou de Geometria Analítica, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número como está impresso. Escreva entre \`$\` toda expressão: vetor \`(1, 2, 3)\`, conjunto, função, equação, desigualdade, fração, expoente e índice.`,
    'Mantenha as partes "(a)", "(b)", "a)", "(i)", "(ii)" como estão impressas, cada uma começando uma linha, e o texto em português, com os acentos.',
    "Um sistema de equações, ou uma conta que o livro põe sozinha e centralizada numa linha, fica entre `\\[` e `\\]`; o sistema usa `\\begin{aligned} x + y &= 0 \\\\ 2x - y &= 3 \\end{aligned}`, uma equação por linha, com o `&` no sinal de igual.",
    ...ALGLIN_COMMON,
    ...COMMON,
  ].join(" ");
}

/**
 * O exercício que atravessa a página ou a coluna: a visão lê cada pedaço à parte, e o pedaço de baixo começa no meio do
 * enunciado, sem o número. Com o prompt do item inteiro o modelo respondia "a imagem não contém o item 20.15" e perdia as partes.
 */
export function alglinItemContPrompt(number: string | null): string {
  const which = number === null ? "um exercício numerado" : `o exercício de número ${number}`;
  return [
    `A imagem é um pedaço do recorte de UM exercício de um livro de Álgebra Linear ou de Geometria Analítica, em português: ${which}, que passa de uma página ou coluna para a outra. O pedaço pode começar pelo número do exercício ou no meio do enunciado (uma parte "(b)", uma conta, uma continuação de frase).`,
    "Transcreva em LaTeX TUDO o que está escrito no pedaço, na ordem impressa. Se ele começa pelo número, comece por ele como está impresso; se começa no meio, comece pelo texto que está lá, SEM inventar o número. Escreva entre `$` toda expressão: vetor, conjunto, função, equação, desigualdade, fração, expoente e índice.",
    'Mantenha as partes "(a)", "(b)", "a)", "(i)", "(ii)" como estão impressas, cada uma começando uma linha, e o texto em português, com os acentos.',
    "Um sistema de equações, ou uma conta que o livro põe sozinha e centralizada numa linha, fica entre `\\[` e `\\]`; o sistema usa `\\begin{aligned} x + y &= 0 \\\\ 2x - y &= 3 \\end{aligned}`, uma equação por linha, com o `&` no sinal de igual.",
    "NUNCA escreva comentário sobre a imagem, nem peça outra imagem, nem diga que o exercício não está no recorte: escreva só a transcrição.",
    ...ALGLIN_COMMON,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo, enunciado, exemplo ou conta em destaque da teoria de Álgebra Linear ou de Geometria Analítica. */
export function alglinTeoriaPrompt(): string {
  return [
    'A imagem é o recorte de um trecho de um livro de Álgebra Linear ou de Geometria Analítica, em português: um parágrafo, um enunciado de teorema, um exemplo ou uma conta em destaque. O rótulo em negrito ("Teorema 3.", "Exemplo 2.1.", "Demonstração:") faz parte do texto.',
    "Transcreva SOMENTE o que está no recorte, em LaTeX. Escreva entre `$` toda expressão, vetor, matriz, índice, expoente e igualdade. Uma conta em destaque, sozinha numa linha (inclusive uma matriz), fica entre `\\[` e `\\]`.",
    ...ALGLIN_COMMON,
    ...COMMON,
  ].join(" ");
}
