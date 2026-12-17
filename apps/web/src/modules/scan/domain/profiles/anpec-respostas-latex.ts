/**
 * A resolução que a visão devolve para o livro das Questões ANPEC (5ª ed.), onde a conta é imagem: a leitura sai em pedaços de
 * poucas linhas, e a conta de várias linhas é cortada no meio do `$$ … $$`. O pedaço traz o fecho sem a abertura
 * ("… = 1$$"), ou a abertura sem o fecho ("$$ f_Y(y) …"), e a trava do LaTeX (`latexProblem`), que lê o `$$` como dois `$`,
 * recusa a resposta inteira ("\frac fora de matemática"). Esta normalização é feita na saída do reconhecimento.
 */

const COMMAND = /\\[A-Za-z]+/;

/** Palavras de frase (quatro letras ou mais) fora dos comandos e do `\text{…}`. */
const proseWords = (text: string): number =>
  (text.replace(/\\(?:begin|end)\{[^{}]*\}/g, " ").replace(/\\text\s*\{[^{}]*\}/g, " ").replace(/\\[A-Za-z]+/g, " ").match(/\p{L}{4,}/gu) ?? []).length;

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

/** O display vazio (sobra da conta que a visão cortou) sai; o parágrafo que ficou só com a conta entra em `bareMathOfAnswer`. */
const withoutEmptyDisplays = (latex: string): string => latex.replace(/\\\[\s*\\\]/g, "");

/**
 * O parágrafo com o fecho sem a abertura (a conta começou no pedaço de cima) ou a abertura sem o fecho (terminou no pedaço de baixo)
 * ganha o par que falta, quando o que fica fora do display não é frase. A quebra de linha com opção (barra dupla e colchete) não abre display.
 */
export function balancedDisplays(latex: string): string {
  return latex
    .split(/(\n[ \t]*\n)/)
    .map((block) => {
      const flat = block.replace(/\\\\/g, "  ");
      const opened = (flat.match(/\\\[/g) ?? []).length;
      const closed = (flat.match(/\\\]/g) ?? []).length;
      if (closed > opened) {
        const before = flat.slice(0, flat.search(/\\\]/));
        return proseWords(before) <= 1 && opened === 0 ? `\\[ ${block.trimStart()}` : block;
      }
      if (opened > closed) {
        const after = flat.slice(flat.lastIndexOf("\\[") + 2);
        return proseWords(after) <= 1 && closed === 0 ? `${block.trimEnd()} \\]` : block;
      }
      return block;
    })
    .join("");
}

/** O comando com os índices e expoentes que ele leva (theta_1^2): o que se põe entre cifrões numa frase. */
const COMMAND_WITH_SCRIPTS = /\\[A-Za-z]+(?:[_^](?:\{[^{}]*\}|[A-Za-z0-9]))*/g;
const NOT_LOOSE_MATH = /\\(?:text|textbf|textit|emph|item|begin|end|includegraphics|caption|label)(?![A-Za-z])|\\\\/;

/**
 * O parágrafo sem nenhum delimitador, mas com linhas de conta no meio e frases com letra grega: a linha que é só conta entra entre
 * cifrões, e na frase só o comando (com os índices) entra em matemática. `looseGreek` não alcança porque o parágrafo tem `_`, `^` e chaves.
 */
export function looseMathLines(latex: string): string {
  return latex
    .split(/(\n[ \t]*\n)/)
    .map((block) => {
      if (block.trim() === "" || /\$|\\[()[\]]/.test(block) || NOT_LOOSE_MATH.test(block)) return block;
      if (!COMMAND.test(block)) return block;
      return block
        .split("\n")
        .map((line) => {
          const text = line.trim();
          if (text === "" || !COMMAND.test(text) || /^\(?[a-z0-9]\)/i.test(text)) return line;
          if (proseWords(text) <= (text.startsWith("\\") ? 5 : 2)) return `$${text}$`;
          return line.replace(COMMAND_WITH_SCRIPTS, (all) => `$${all}$`);
        })
        .join("\n");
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
  return looseGreek(looseMathLines(bareMathOfAnswer(balancedDisplays(withoutEmptyDisplays(displaysOfAnswer(spaced))))));
}

/** Os livros (`--livro` do script de aplicação) cujas respostas passam por `anpecAnswerMath`: 5ª ed., Micro e Matemática (Bittencourt traz LaTeX próprio). */
const BOOKS_WITH_NORMALIZED_ANSWERS: ReadonlySet<string> = new Set(["anpec5", "anpec", "micro", "mat"]);

export const normalizesAnswerMath = (book: string): boolean => BOOKS_WITH_NORMALIZED_ANSWERS.has(book);
