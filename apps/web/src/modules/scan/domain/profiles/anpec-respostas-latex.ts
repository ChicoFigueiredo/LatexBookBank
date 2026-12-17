/**
 * A resolução que a visão devolve para o livro das Questões ANPEC (5ª ed.), onde a conta é imagem: a leitura sai em pedaços de
 * poucas linhas, e a conta de várias linhas é cortada no meio do `$$ … $$`. O pedaço traz o fecho sem a abertura
 * ("… = 1$$"), ou a abertura sem o fecho ("$$ f_Y(y) …"), e a trava do LaTeX (`latexProblem`), que lê o `$$` como dois `$`,
 * recusa a resposta inteira ("\frac fora de matemática"). Esta normalização é feita na saída do reconhecimento.
 */

const COMMAND = /\\[A-Za-z]+/;

/** Palavras de frase (quatro letras ou mais) fora dos comandos e do `\text{…}`. */
const proseWords = (text: string): number =>
  (text.replace(/\\text\s*\{[^{}]*\}/g, " ").replace(/\\[A-Za-z]+/g, " ").match(/\p{L}{4,}/gu) ?? []).length;

/** `$$ … $$` vira `\[ … \]`; o `$$` sem par no parágrafo ganha o par que falta (a conta foi cortada ao meio). */
export function displaysOfAnswer(latex: string): string {
  return latex
    .split(/(\n[ \t]*\n)/)
    .map((block) => {
      const parts = block.split(/(?<!\\)\$\$/);
      if (parts.length === 1) return block;
      // O que vem antes do primeiro `$$` é conta (sem frase), e não é um `$…$` completo: o parágrafo começou dentro de um display.
      const before = parts[0]!;
      let open = before.trim() !== "" && proseWords(before) <= 1 && !/\$/.test(before) && (COMMAND.test(before) || /[\^_=]/.test(before));
      let out = open ? "\\[ " : "";
      parts.forEach((part, index) => {
        out += part;
        if (index === parts.length - 1) return;
        out += open ? " \\]" : "\\[ ";
        open = !open;
      });
      return open ? `${out} \\]` : out;
    })
    .join("");
}

/** O parágrafo que é só conta, sem delimitador nenhum ("Var(X) = E[Var(X \mid Y)]"): vai para `\[ … \]`. */
export function bareMathOfAnswer(latex: string): string {
  return latex
    .split(/(\n[ \t]*\n)/)
    .map((block) => {
      if (block.trim() === "" || /\$|\\\[|\\\]|\\\(|\\begin\{(?:itemize|enumerate|tabular)\}|\\item/.test(block)) return block;
      if (!COMMAND.test(block) && !/[\^_]/.test(block)) return block;
      return proseWords(block) <= (block.trimStart().startsWith("\\") ? 5 : 2) ? `\\[ ${block.trim()} \\]` : block;
    })
    .join("");
}

const CIRCLED = "⓪①②③④";
const GREEK = /\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|pi|rho|sigma|tau|phi|omega|Sigma|Omega|Delta|Gamma|neq?|leq?|geq?|approx)(?![A-Za-z])/g;

/** A letra grega solta numa frase sem nenhum `$` ("o parâmetro \rho"): entra na conta, `$\rho$`. */
function looseGreek(latex: string): string {
  return latex
    .split(/(\n[ \t]*\n)/)
    .map((block) => (/\$|\\\[|\\\(|\\begin|[_^{}]/.test(block) || proseWords(block) < 3 ? block : block.replace(GREEK, (all) => `$${all}$`)))
    .join("");
}

/** A saída do reconhecimento das respostas da 5ª ed., com a conta cortada e a conta sem delimitador arrumadas. */
export function anpecAnswerMath(latex: string): string {
  // O marcador circulado do item vira "(n)", que é o que `lettersOfResolution` reconhece.
  const glyphs = latex.replace(/[⓪①②③④]/gu, (c) => `(${CIRCLED.indexOf(c)})`);
  // "\logrenda" é o `\log renda` sem o espaço.
  const modern = glyphs.replace(/\{\\rm\s+([^{}]*)\}/g, "\\mathrm{$1}");
  const spaced = modern.replace(/\\(log|ln)(?=[a-z]{3,})/g, "\\$1 ");
  return looseGreek(bareMathOfAnswer(displaysOfAnswer(spaced)));
}
