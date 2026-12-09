/**
 * O prompt de visão do *Student Solutions Manual* de Young e Freedman (`book-young-solutions-v1`).
 *
 * A camada de texto do PDF perde o ponto decimal ("22 53 N" por 22.53 N), o "=" e o "−", separa as
 * frações em pedaços soltos e empilha os parênteses grandes em cinco linhas: é a visão que devolve a
 * conta, no recorte de **uma** resolução. O livro é em inglês, com ponto decimal e unidades SI.
 */

const UNITS =
  "As unidades vão em `\\mathrm{}` (`12\\,\\mathrm{m/s}`, `3.0\\times10^{5}\\,\\mathrm{N}`, `\\mathrm{kg\\cdot m/s^2}`, `45^\\circ`), com um espaço fino entre o número e a unidade. O ponto decimal fica como está impresso (`1.61`), nunca vírgula.";

const VECTORS =
  "Vetor: `\\vec{A}`, `\\vec{F}`; vetor unitário: `\\hat{\\imath}`, `\\hat{\\jmath}`, `\\hat{k}`; a seta de vetor desenhada sobre a letra é do vetor, não um `G` solto.";

const STRICT = "Não resolva, não corrija, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.";

/**
 * A resolução de um exercício, problema ou problema desafio: `IDENTIFY`, `SET UP`, `EXECUTE`, `EVALUATE`,
 * com as partes `(a)`, `(b)` e a conta em destaque.
 */
export function youngResolucaoPrompt(number: string | null): string {
  const which = number === null ? "a resolução numerada que começa no alto do recorte" : `a resolução ${number}`;
  return [
    "A imagem é o recorte da RESOLUÇÃO de UM exercício do manual de soluções de um livro de física universitária, em inglês. Nas bordas podem aparecer pedaços de resoluções vizinhas, o cabeçalho corrente e a marca d'água (`https://www.jamarana.com`, `https://t.me/universitarios`): ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, sem o número. O texto em inglês fica como está impresso.`,
    "As quatro etapas começam cada uma num parágrafo novo, com o rótulo em negrito: `\\textbf{IDENTIFY:}`, `\\textbf{SET UP:}`, `\\textbf{EXECUTE:}`, `\\textbf{EVALUATE:}`. As partes `(a)`, `(b)`, `(i)`, `(ii)` começam uma linha cada, com a letra entre parênteses. Uma conta em destaque, armada em várias linhas, vira uma linha por linha, na mesma ordem, cada uma separada da anterior por uma linha em branco.",
    "Escreva entre `$` toda expressão: grandeza, fórmula, fração (`\\frac{a}{b}`), raiz (`\\sqrt{x}`), potência, índice (`v_x`, `a_{\\mathrm{av}\\text{-}x}`), integral, derivada, letra grega, desigualdade e igualdade. Mantenha cada número exatamente como está impresso, com todos os dígitos.",
    UNITS,
    VECTORS,
    "Figuras, gráficos, diagramas e a legenda `Figure N.M` NÃO são texto: não os descreva nem os transcreva. Se o recorte tem só uma figura, devolva vazio.",
    STRICT,
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}
