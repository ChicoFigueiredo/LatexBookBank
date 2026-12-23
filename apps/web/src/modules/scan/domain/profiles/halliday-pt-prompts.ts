/**
 * Os prompts de visão dos livros de Física escaneados em português (Halliday e Resnick, *Fundamentos de Física*; `halliday-pt-kit.ts`).
 *
 * A camada de OCR acerta as palavras e erra os números, os expoentes e os símbolos; a visão lê o recorte do item e escreve a
 * matemática em LaTeX. A **unidade** vai sempre em `\mathrm{}`, logo depois do número e separada dele por `\,`
 * (`$6{,}37 \times 10^{6}\,\mathrm{m}$`, `$9{,}8\,\mathrm{m/s^2}$`: o formato do gabarito com unidade combinado com o Math Derive, BRIEF de
 * 2026-12-09), escrita como no livro, sem converter nem arredondar; a grandeza que é variável fica em itálico e a constante física, como
 * símbolo (`c`, `G`, `\hbar`, `k_B`), sem trocar pelo valor. O
 * número é português (vírgula decimal, `{,}` dentro do `$`; o ponto de milhar fica como está impresso), o vetor leva `\hat{\imath}`,
 * `\hat{\jmath}`, `\hat{k}` ou `\vec{F}` como impresso, e o ponto de dificuldade (`•`, `••`, `•••`) que precede o número do
 * problema não é texto do problema.
 */

const NOTATION =
  "Escreva toda expressão matemática entre `$` (fórmula em destaque entre `\\[ … \\]`), inclusive a letra que é variável ou grandeza (`$x$`, `$v_0$`, `$\\Delta t$`): índices e expoentes, frações (`\\frac{a}{b}`), raízes, somatórios, integrais, vetores (`\\vec{F}`, `\\hat{\\imath}`, `\\hat{\\jmath}`, `\\hat{k}`), letras gregas, o produto escalar e o vetorial (`\\cdot`, `\\times`), `\\Delta`, `\\partial`, `\\pm`. O número leva vírgula decimal (`$9{,}8$`) e a notação científica é `$3{,}0 \\times 10^{5}$`. A UNIDADE vai em letra reta, `\\mathrm{}`, logo depois do número e separada dele por `\\,`: `$12\\,\\mathrm{m/s}$`, `$3{,}0 \\times 10^{5}\\,\\mathrm{N}$`, `$5{,}0\\,\\mathrm{kg\\cdot m^2/s}$`, `$20\\,^\\circ\\mathrm{C}$`, `$\\mathrm{N\\cdot m}$`, `$\\mu\\mathrm{m}$`. Escreva o número e a unidade COMO NO LIVRO, com os mesmos algarismos: não converta de unidade nem arredonde. A letra que é grandeza (`m` massa, `v` velocidade) fica em itálico normal (`$\\frac{1}{2} m v^2$`), nunca em `\\mathrm`; a constante física fica como símbolo (`$c$`, `$G$`, `$\\hbar$`, `$k_B$`, `$N_A$`, `$g$`), sem trocar pelo valor.";

const COMMON = [
  "Mantenha as palavras em português, a pontuação e os rótulos das partes `(a)`, `(b)`, … exatamente como impressos, cada parte começando uma linha.",
  "Figuras, gráficos, diagramas, tabelas de dados desenhadas e as legendas (`Figura 2-14 Pergunta 1.`) NÃO são texto: não os descreva nem os transcreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que está cortado.",
  "Responda só com a transcrição, sem cercas de código e sem comentários seus. NÃO use Markdown: nada de `**negrito**`, `*itálico*` nem `#`; a palavra impressa em negrito ou itálico é texto simples.",
];

/** O problema, a pergunta ou o teste: o número, o enunciado e as partes, só o que está no recorte. */
export function fisItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM problema (ou pergunta) de um livro de Física, em português. Pedaços dos itens vizinhos podem aparecer nas bordas: ignore-os.",
    `Transcreva SÓ ${which}, em LaTeX, começando pelo número impresso${number === null ? "" : ` ("${number}")`} sem os pontinhos de dificuldade (\`•\`, \`••\`, \`•••\`) que o precedem. Cada parte (\`(a)\`, \`(b)\`) começa uma linha.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O trecho de teoria, com a fórmula no meio e em destaque. */
export function fisTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de Física, em português: prosa com fórmulas no meio da frase, uma definição, uma equação em destaque com o número `(2-3)` à direita, uma lista de grandezas ou um resumo de capítulo.",
    "Transcreva SÓ o que está no recorte, na ordem impressa, em LaTeX. A prosa fica como texto, sem `$`. A equação em destaque vai em linha própria; se houver um número impresso ao lado dela, copie-o em `\\tag{…}`; sem número impresso, não use `\\tag`. NÃO copie a cabeça corrente (`CAPÍTULO 2`, `MEDIÇÃO 7`) nem o número da página.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O exemplo: o enunciado, a ideia-chave, os cálculos e a resposta, em duas colunas dentro da caixa. */
export function fisExemploPrompt(): string {
  return [
    "A imagem é o recorte de UM Exemplo de um livro de Física, em português: o rótulo `Exemplo`, o título, o enunciado, a `IDEIA-CHAVE` (às vezes mais de uma), os `Cálculos` com as equações em destaque, `(Resposta)` e um comentário final. A caixa pode ter duas colunas: leia a da esquerda inteira e depois a da direita, e uma fórmula que ocupa a largura toda vem na ordem em que está impressa.",
    "Transcreva SÓ o que está no recorte, em LaTeX: o título numa linha (`\\textbf{…}`), depois o texto como impresso, as palavras `Ideia-chave` e `Cálculos` em `\\textbf{}`, cada equação em destaque em linha própria; se houver um número impresso ao lado dela, copie-o em `\\tag{…}`; sem número impresso, não use `\\tag`; e `(Resposta)` no fim da linha em que está. NÃO copie a cabeça corrente nem o número da página.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do volume ("Respostas dos Testes e das Perguntas e Problemas Ímpares"), uma página por vez. Cada capítulo
 * tem três listas — `T` (testes), `P` (perguntas) e `PR` (problemas) —, em parágrafo corrido e em duas colunas, com várias
 * respostas na mesma linha (`1. 14 rev 3. (a) 4,0 rad/s; (b) 11,9 rad/s 5. 11 rad/s`). Quem separa o que é de quem são o capítulo,
 * a lista e o número (`splitAnswerBlock`); o modelo escreve `Capítulo N` e `Lista T|P|PR` em linhas próprias e uma resposta por linha, e `converterRespostas` os troca pelo código da lista (`Exercícios 5.T`, `5.P` e `5`).
 */
export function fisRespostaPrompt(): string {
  return [
    "A imagem é um TRECHO de uma coluna da seção de RESPOSTAS no fim de um livro de Física, em português (a página tem duas colunas e este recorte é só parte de uma delas; pode começar ou terminar no meio de uma resposta). Cada capítulo abre com `CAPÍTULO N` e tem até três listas, marcadas por `T` (testes), `P` (perguntas) e `PR` (problemas); em cada lista as respostas vêm em parágrafo corrido, só as de número ímpar (`1. … 3. … 5. …`), e várias respostas ficam na mesma linha. Uma resposta pode continuar da página anterior, sem número.",
    "Transcreva SÓ o que está no recorte, em LaTeX, de cima para baixo, sem completar o que está cortado e sem inventar número nem valor. Onde o cabeçalho `CAPÍTULO N` aparece, escreva `Capítulo N` sozinho numa linha; onde uma lista começa (a marca `T`, `P` ou `PR` no começo de um parágrafo, seguida de `1.`), escreva `Lista T`, `Lista P` ou `Lista PR` sozinho numa linha, e continue com as respostas; não copie a marca nem outra cabeça. CADA resposta começa numa linha própria, com o número impresso, um ponto e a resposta: `3. $-3{,}15\\,\\mathrm{J}$`. Várias respostas da mesma linha impressa viram uma linha cada; as partes `(a)`, `(b)` de uma resposta ficam na linha dela. A resposta de texto (`igual`, `menor`, `(veja a Equação 10-40)`) fica como texto. Se as primeiras linhas da página continuam a resposta da página anterior, escreva-as primeiro SEM número e SEM código de lista (a lista já aberta continua). NÃO copie a cabeça corrente (`RESPOSTAS 337`) nem o número da página, e não invente número.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
