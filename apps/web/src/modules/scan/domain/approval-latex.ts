import {
  escapeLatexText,
  hasUnreadableSymbol,
  UNICODE_MATH,
  UNICODE_MATH_CHARS,
  UNREADABLE_CHAR,
} from "@modules/latex/domain/latex-escape";

import { isGeometriaBook, readingProblem, trimAnswer, trimInvention, type ReadingContext } from "./geometria-capture-guard";
import { contentReadingProblem, digitalLatexProblem, isDigitalBook, questionReadingProblem, unsupportedChar, withoutAxisLabels, withoutUnsupported } from "./digital-capture-guard";
import { segmentProblem } from "./latex-guard";
import { withoutInventedTail, withoutModelChatter } from "./recognition-drift";
import { itemizeLetterLists, lettersFromItems, lettersOfMarks, withoutItemMark } from "./profiles/anpec-marcadores";
import { labelsOut } from "./profiles/book-schaum-v1";
import { VISION_CLOSE, VISION_OPEN } from "./resolution-layout";
import type { ScanItem } from "./scan-item";

/**
 * O LaTeX que um item leva para o acervo (ADR 0002).
 *
 * O que vale, em ordem: o LaTeX que a pessoa revisou; o que o reconhecimento matemático devolveu;
 * e, só na falta dos dois, o texto da camada do PDF, escapado. O texto cru passa por um mínimo de
 * limpeza — hifenização de fim de linha, o rótulo que já vai em `originalLabel` —, nunca por
 * reescrita.
 */

const EXERCISE_LABEL =
  /^\s*(?:(?:exerc[ií]cio|problema|exercise|problem)\s+\d+(?:\.\d+)*\s*[.:)]?|\d{1,2}[-–]\d{1,3}\s*[.)]|(?:\d ?\d{3}|\d{1,3}(?:\.\d{1,3})*)\s*[.)])\s*/i;
const QUESTION_HEADER = /^\s*QUEST[AÃ]O\s+\d{1,3}\s*$/i;
const ITEM_LABEL = /^\s*\(?([a-z]|[ivx]{1,5})\)\s*/i;
/**
 * A letra da alternativa — maiúscula ou minúscula.
 *
 * O ENEM imprime "A", o Iezzi imprime "a)". Aceitar as duas é seguro porque este extrator só roda
 * quando o tipo da questão pede alternativas, e quem decide o tipo é a zona (ADR 0009): no corpo
 * do livro, onde "a)" é item de exercício discursivo, ele nem é chamado.
 */
const ALTERNATIVE = /^\s*([A-Ea-e])(?:\t|\)|\.|\s|$)\s*(.*)$/;

/**
 * Uma letra de alternativa **em qualquer ponto** do texto — "b) 410" no meio da linha.
 *
 * Exige espaço (ou o começo) antes da letra: "(b)" e "f(x)" não são alternativa, e é o espaço
 * que as separa de "a) 60 b) 410", em que as cinco vêm na mesma linha. O espaço é conferido e não
 * consumido: com a matemática apagada (`outsideMath`), "a) $0$ b)" vira "a)     b)", e consumir os
 * brancos depois de "a)" tirava do "b)" o espaço de que ele precisa.
 */
const INLINE_ALTERNATIVE = /(?<=^|\s)([A-Ea-e])\)/g;

/** Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha. */
export function joinLines(lines: readonly string[]): string {
  let text = "";
  for (const line of lines.map((l) => l.trim()).filter((l) => l !== "")) {
    if (text.endsWith("-") && /^\p{Ll}/u.test(line)) text = text.slice(0, -1) + line;
    else text = text === "" ? line : `${text} ${line}`;
  }
  return text;
}

/**
 * O que o modelo escreve em Markdown apesar de instruído a escrever LaTeX: o negrito `**…**`. No
 * vol. 1 do *Fundamentos*, "**função constante**" (item 80) saía com os asteriscos no PDF — e,
 * somado ao negrito que a camada de texto marca, como `**\textbf{função constante}**`.
 */
export function modelLatex(latex: string): string {
  const bold = latex
    .replace(/\*\*\s*(\\textbf\{[^{}]*\})\s*\*\*/g, "$1")
    .replace(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g, "\\textbf{$1}");
  // O "R$" do dinheiro: o "$" abria matemática e o resto do enunciado não compilava (R$ 700,00).
  // `{n \choose p}`, que o amsmath recusa ("Foreign command \atopwithdelims"), e o `#` solto
  // ("You can't use macro parameter character #") — os dois do vol. 5, de combinatória.
  const fixed = bold
    .replace(
      /\{([^{}]*?)\\choose([^{}]*?)\}/g,
      (_, top: string, bottom: string) => `\\binom{${top.trim()}}{${bottom.trim()}}`,
    )
    .replace(/(?<!\\)#/g, "\\#")
    // O colchete duplo da parte inteira (⟦x⟧): o `stmaryrd` não está no preâmbulo, e `[\![` desenha o mesmo.
    .replace(/\\llbracket(?![A-Za-z])/g, "[\\![")
    .replace(/\\rrbracket(?![A-Za-z])/g, "]\\!]");
  return combiningHat(
    textInMath(angleHats(wrapBareMath(balanceDisplays(closeEnvironments(withoutRefusal(fixed.replace(/R\$(?=\s*\d)/g, "R\\$"))))))),
  );
}

/**
 * A recusa do modelo quando o recorte não tem o que se pediu — "The provided image does not
 * contain exercise number 29…", "I am sorry, but the provided image does not contain…" (Axler,
 * Meyer): a frase e o que vem depois dela na linha são do modelo, não do livro.
 */
function withoutRefusal(latex: string): string {
  return latex
    .replace(/[ \t]*(?:I(?: am|'m) sorry,? but )?[Tt]he (?:(?:provided|attached) image|image provided)\b[^\n]*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

const INNER_MATH_ENVIRONMENT = /^(?:[pbvBV]?matrix|smallmatrix|cases|array|aligned|split|gathered)$/;

/**
 * A leitura que o modelo deixa pela metade — uma matriz de várias linhas cortada no fim da resposta:
 * "= \begin{pmatrix} \]" — ganha o `\end` que falta antes de fechar a equação ou o texto, para que o
 * resto do bloco compile ("\begin{pmatrix} ended by \end{equation*}").
 */
export function closeEnvironments(latex: string): string {
  const stack: string[] = [];
  let out = "";
  let last = 0;
  const closeAt = (at: number): void => {
    if (stack.length === 0) return;
    out += latex.slice(last, at) + stack.reverse().map((name) => `\\end{${name}}`).join(" ") + " ";
    stack.length = 0;
    last = at;
  };
  for (const found of latex.matchAll(/\\(begin|end)\{([A-Za-z*]+)\}|\\\]|\\\)|\$\$/g)) {
    if (found[1] === "begin") {
      if (INNER_MATH_ENVIRONMENT.test(found[2]!)) stack.push(found[2]!);
    } else if (found[1] === "end") {
      const at = stack.lastIndexOf(found[2]!);
      if (at >= 0) stack.length = at;
    } else closeAt(found.index!);
  }
  closeAt(latex.length);
  return out + latex.slice(last);
}

/**
 * A janela de teoria que corta uma equação no meio (livros de álgebra linear, matrizes de várias
 * linhas): o modelo devolve "… \]" sem o "\[" que abriu, ou "\[ …" sem o fecho, e o pdflatex recusa
 * ("Bad math environment delimiter"). Cada pedaço fecha o que abriu: o "\]" sem abertura ganha o
 * "\[" no começo, e o "\[" sem fecho ganha o "\]" no fim.
 */
export function balanceDisplays(latex: string): string {
  let depth = 0;
  let needsOpen = false;
  let out = "";
  let last = 0;
  for (const found of latex.matchAll(/(?<!\\)\\([[\]])/g)) {
    if (found[1] === "[") {
      if (depth === 1) {
        // "\\[" dentro de "\\[": o segundo é descartado.
        out += latex.slice(last, found.index);
        last = found.index! + found[0].length;
      }
      depth = 1;
    } else if (depth === 0) needsOpen = true;
    else depth = 0;
  }
  out += latex.slice(last);
  if (needsOpen) out = `\\[ ${out.trimStart()}`;
  if (depth === 1) out = `${out.trimEnd()} \\]`;
  return out;
}

/**
 * O circunflexo combinado do ângulo — "AB̂C", U+0302 depois da letra —, que o pdflatex recusa:
 * `\hat{B}` dentro da conta, `$\hat{B}$` fora dela (vol. 7 do Fundamentos). E o `\hat` que o
 * modelo deixa solto no texto — "o ângulo \hat{B}" — vai para a conta ("\hat allowed only in math
 * mode", vol. 9).
 */
function combiningHat(latex: string): string {
  const masked = outsideMath(latex);
  const combined = latex.replace(/([A-Za-z])̂/g, (_, letter: string, at: number) =>
    masked[at] === letter ? `$\\hat{${letter}}$` : `\\hat{${letter}}`,
  );
  const remasked = outsideMath(combined);
  return combined.replace(/\\(?:hat|widehat)\{[^{}]*\}/g, (found: string, at: number) =>
    remasked[at] === "\\" ? `$${found}$` : found,
  );
}

/** A letra com circunflexo — o ângulo da geometria, "BÂM", "PĈM", "ê" — e a base dela. */
const CIRCUMFLEXED = "ÂĈÊĜĤÎĴÔŜÛŴŶẐâĉêĝĥîĵôŝûŵŷẑ";
const baseOf = (char: string): string => char.normalize("NFD").charAt(0);
const LONE_CIRCUMFLEX = new RegExp(`(?<![a-zà-ÿ])[${CIRCUMFLEXED}](?![a-zà-ÿ])`, "g");
const TEXT_GROUP = /(\\(?:text|textrm|textbf|textit|mathrm|operatorname|mbox)\s*\{[^{}]*\})/;

/**
 * O ângulo com circunflexo dentro da conta (vol. 9, geometria plana): o modelo escreve
 * "$\widehat{BÂM}$", "$\hat{ê}$" e "$PÔP'$", e o pdflatex recusa a letra acentuada em modo
 * matemático ("Command \^ invalid in math mode") — o Ĉ nem é latin-1. Dentro do `\hat` e do
 * `\widehat`, a letra perde o circunflexo (o chapéu já está em cima); solta, vira `\hat`. Só a letra
 * que não é parte de palavra: "ângulo" e "você" dentro da conta são da `textInMath`, e o
 * `\text{…}` não é tocado.
 */
function angleHats(latex: string): string {
  return latex.replace(MATH, (math) =>
    math
      .split(TEXT_GROUP)
      .map((piece, index) =>
        index % 2 === 1
          ? piece
          : piece
              .replace(
                /\\(widehat|hat)\{([^{}]*)\}/g,
                (_, command: string, argument: string) =>
                  `\\${command}{${[...argument].map((char) => (CIRCUMFLEXED.includes(char) ? baseOf(char) : char)).join("")}}`,
              )
              .replace(LONE_CIRCUMFLEX, (char) => `\\hat{${baseOf(char)}}`),
      )
      .join(""),
  );
}

/** Dentro da conta: o `\text{…}` que já está lá, a palavra acentuada, o º e o ª. */
const IN_MATH =
  /\\(?:text|textrm|textbf|textit|mathrm|operatorname|mbox)\s*\{[^{}]*\}|\p{L}*[À-ÖØ-öø-ÿ]\p{L}*|º|ª/gu;

/**
 * A palavra acentuada dentro da conta vai para `\text{…}`, e o º e o ª viram expoente (D78).
 *
 * O modelo escreve "$área = b \cdot h$" e "$1º$", e o pdflatex recusa a letra acentuada em modo
 * matemático ("Command \' invalid in math mode") — no vol. 7 do Fundamentos, onde "área" e
 * "distância" aparecem dentro das contas. O que já está em `\text{…}` fica como está.
 */
function textInMath(latex: string): string {
  return latex.replace(MATH, (math) =>
    math.replace(IN_MATH, (found) =>
      found.startsWith("\\")
        ? found
        : found === "º"
          ? "^{\\circ}"
          : found === "ª"
            ? "^{a}"
            : `\\text{${found}}`,
    ),
  );
}

/** O que só existe em matemática: o comando de símbolo, o ambiente de casos, o expoente e o índice. */
const MATH_ONLY =
  /\\(?:d?frac|sqrt|cdot|times|in|notin|leq?|geq?|neq?|iff|implies|Rightarrow|Leftrightarrow|rightarrow|subset|supset|subseteq|supseteq|cup|cap|left|right|Delta|alpha|beta|gamma|theta|lambda|pi|forall|exists|circ|pm|infty|mathbb|overline|mathbf|mathrm|operatorname|ln|log|sin|cos|tan|sec|csc|cot|sinh|cosh|tanh|coth|lim|int|iint|iiint|oint|sum|prod|approx|langle|rangle|nabla|partial|bar|sen|tg|cotg|arcsen|arcsin|arccos|arctan|tau|rho|sigma|phi|omega|mu|nu|epsilon|delta|Sigma|Omega|Phi|Gamma|llbracket|rrbracket|lfloor|rfloor|lceil|rceil|cdots|ge|le|ne|to|mapsto)(?![A-Za-z])|\\begin\{(?:cases|array|[bpvBV]?matrix|smallmatrix|aligned|gathered|split)\}|[\^_]/;
const DELIMITED = /\$|\\\(|\\\[|\\begin\{(?:equation|align|gather|multline)\*?\}/;
const TEXT_STRUCTURE = /\\begin\{(?:tabular|itemize|enumerate|figure|center)\}|\\item(?![A-Za-z])/;
const LEADING_LABEL = /^\s*\\textbf\{[^{}]*\}\s*/;

/** Palavras de frase — quatro letras ou mais —, fora dos comandos e do `\text{…}` de dentro da conta. */
const proseWords = (block: string): number =>
  (
    block
      .replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, " ")
      .replace(/\\text\s*\{[^{}]*\}/g, " ")
      .replace(/\\[A-Za-z]+/g, " ")
      .match(/\p{L}{4,}/gu) ?? []
  ).length;

/**
 * O parágrafo que é só conta e veio sem delimitador vai para `\[ \]` (D78).
 *
 * O modelo escreve a linha de conta solta — "S = \{x \in \mathbb{R} | …\}", o sistema em
 * `cases` — e o documento não compila: no vol. 1, 71 de 1.120 documentos davam "Missing $
 * inserted". Só o parágrafo sem delimitador nenhum, sem tabela nem lista, e com no máximo duas
 * palavras de frase; o rótulo em negrito do começo ("Resolução.") fica fora da conta. A frase com
 * conta solta no meio fica como está: adivinhar onde a conta começa erraria mais do que acerta.
 */
/** O `$` de um parágrafo, sem o `\$` do dinheiro e sem o `$$`. */
const SINGLE_DOLLAR = /(?<![\\$])\$(?!\$)/g;

/**
 * O parágrafo com um `$` sem par (D78): o modelo abre a conta e não fecha ("Prove que $(A - B)
 * \subset A, \forall A."), ou fecha uma que não abriu ("… é intervalo fechado à direita.$"). Se o
 * último `$` encerra o parágrafo, ele é o que sobra; senão, falta o de fechar, no fim.
 */
function balanceDollars(block: string): string {
  if ((block.match(SINGLE_DOLLAR) ?? []).length % 2 === 0) return block;
  const body = block.trimEnd();
  const tail = block.slice(body.length);
  return body.endsWith("$") && !body.endsWith("\\$")
    ? `${body.slice(0, -1)}${tail}`
    : `${body}$${tail}`;
}

function wrapBareMath(latex: string): string {
  return latex
    .split(/(\n\s*\n)/)
    .map(balanceDollars)
    .map((block) => {
      if (block.trim() === "" || TEXT_STRUCTURE.test(block) || !MATH_ONLY.test(block)) return block;
      if (DELIMITED.test(block)) return wrapBareLines(block);
      const label = LEADING_LABEL.exec(block)?.[0] ?? "";
      const body = block.slice(label.length).trim();
      if (body === "" || proseWords(body) > 2) return wrapBareLines(block);
      return `${label}\\[ ${body} \\]`;
    })
    .join("");
}

/** O que abre e fecha conta ou ambiente numa linha: o `$`, o `$$`, o `\[ \]`, o `\begin` e o `\end`. */
const OPENERS = /\\\$|\$\$|\$|\\\[|\\\]|\\begin\s*\{[^{}]*\}|\\end\s*\{[^{}]*\}/g;

/**
 * No parágrafo misto, a linha de conta solta (D78): o vol. 4 do Fundamentos trazia "a_2 = a_1 + r"
 * numa linha e "$a_n$" na seguinte, e o parágrafo, por ter `$`, ficava como estava — 18 documentos
 * sem compilar. Só a linha que começa e termina fora de conta e de ambiente aberto antes dela, e
 * que é conta (o critério do parágrafo inteiro, numa linha só).
 */
function wrapBareLines(block: string): string {
  let inMath = false;
  let depth = 0;
  return block
    .split("\n")
    .map((line) => {
      const outsideBefore = !inMath && depth === 0;
      for (const [token] of line.matchAll(OPENERS)) {
        if (token === "\\$") continue;
        if (token === "$" || token === "$$") inMath = !inMath;
        else if (token === "\\[") inMath = true;
        else if (token === "\\]") inMath = false;
        else if (token.startsWith("\\begin")) depth++;
        else depth = Math.max(0, depth - 1);
      }
      const body = line.trim();
      const bare =
        outsideBefore &&
        !inMath &&
        depth === 0 &&
        body !== "" &&
        !DELIMITED.test(line) &&
        !TEXT_STRUCTURE.test(line) &&
        MATH_ONLY.test(line) &&
        proseWords(body) <= 2;
      return bare ? `\\[ ${body} \\]` : line;
    })
    .join("\n");
}

/**
 * A leitura da questão inteira, com os itens (⓪ a ④) abrindo pela letra (ANPEC 5ª ed., `visionIsSource`): a visão leu o recorte em
 * pedaços, e o círculo repetido ("$\circ$ … $\circ$ …") só vale a letra seguinte vendo a leitura toda.
 */
const inWhole = (item: ScanItem, latex: string): string => (item.kind === "QUESTION" && item.metadata["visionIsSource"] === 1 && item.metadata["itemsApart"] !== 1 ? lettersOfMarks(latex) : latex);

/**
 * O LaTeX pronto do item: o revisado fica como a pessoa deixou; o do modelo perde a resolução que
 * ele inventou (`withoutInventedTail`) e passa por `modelLatex` — na aprovação, para valer também
 * para o que foi reconhecido antes da regra.
 */
const readyLatex = (item: ScanItem): string | null =>
  item.reviewedLatex ??
  (item.mathResult
    ? straightQuotes(
        modelLatex(
          // `keepTail`: a conta do livro é desenho (Schaum de Álgebra Linear), a camada só tem a prosa, e a resolução
          // que a visão leu depois dela é a do livro, não cauda inventada.
          item.metadata["keepTail"] === 1
            ? withoutModelChatter(item.mathResult.latex)
            : withoutInventedTail(item.text, withoutModelChatter(inWhole(item, item.mathResult.latex))),
        ),
      )
    : null);

/**
 * O LaTeX que o perfil montou da geometria do PDF digital (Álgebra do Baldor) — `item.latex` —, e
 * que vale quando não há revisão nem visão: a fração que o texto linear escreve "(1)/(2)" sai
 * `\frac{1}{2}`. A prosa dele já vem escapada (`\$`, `\%`).
 *
 * Só vale quando **difere** do texto: nos perfis por OCR o LaTeX é nulo ou igual ao texto cru, e
 * o texto escapado é o que sempre se gravou. E só sem `reviewedText`: se a pessoa editou o texto,
 * o texto manda, e este LaTeX descreveria o que ela apagou. Quem chama já tentou `readyLatex`.
 */
const profileLatex = (item: ScanItem): string | null =>
  item.reviewedText === null &&
  item.latex !== null &&
  item.latex.trim() !== "" &&
  item.latex !== item.text
    ? item.latex
    : null;

const reviewedOrRecognized = (item: ScanItem): string | null => {
  const ready = readyLatex(item) ?? profileLatex(item);
  return ready === null ? null : withLatexSymbols(ready);
};

const textOf = (item: ScanItem): string => item.reviewedText ?? item.text;

/** Onde o rótulo do livro acaba e o texto começa: "Exemplo 3.", "Exemplo 2.4:", "Exemplo 7)". */
const LABEL_PREFIX = /^\s*\S+\s+\d+(?:\.\d+)*\s*[.:)]?\s*/;

/** O item do livro digital como a aprovação deve usá-lo, e por que a captura dele vai à revisão. */
export interface DigitalGuarded {
  readonly item: ScanItem;
  /** Uma frase por motivo; vazio quando passou. */
  readonly problems: readonly string[];
}

/** O texto que o modelo escreve em vez do LaTeX da faixa: "a imagem está vazia", "transcrição". */
const SEGMENT_META = /imagem|transcri|n[ãa]o h[áa]|n[ãa]o cont[ée]m|n[ãa]o foi poss|pixelad|\bvazia\b|the image|no text|unable|cannot/i;

/**
 * O número do exercício que a visão pôs na frente da fórmula ("3. a) $\lim…$"): o prompt pede para manter o número
 * se estiver no recorte, e o modelo o inventa em 2% das faixas, quase sempre "3.". O número do exercício vem da camada
 * de texto, então na faixa de fórmula ele só pode ser lixo.
 */
const LEADING_NUMBER = /^\s*\d{1,2}\.\s+(?=\S)/;

/** O mais que uma imagem de `w` x `h` pt comporta de fórmula, em caracteres sem comando: acima disso é invenção ("3. f(x) = cases…" numa imagem de 11 pt). */
const fitsImage = (reading: string, size: string | undefined): boolean => {
  const [w, h] = (size ?? "").split("|").map(Number);
  if (!w || !h) return true;
  const chars = reading.replace(/\\[A-Za-z]+|[\s{}$\\^_&]/g, "").length;
  return chars <= (w * h) / 20 + 6;
};

/** O número circulado que marca a equação ("①") não está no repertório do LaTeX: vira `\text{\textcircled{\scriptsize 1}}`. */
const circledNumbers = (latex: string): string =>
  latex.replace(/[①-⑳]/g, (char) => `\\text{\\textcircled{\\scriptsize ${char.codePointAt(0)! - 0x245f}}}`);

/** A conta em destaque lida: a fórmula sozinha numa linha, que o `$…$` do modelo vira `\[…\]`. */
const asDisplay = (latex: string): string => {
  const alone = /^\$([^$]+)\$$/.exec(latex.trim());
  return alone ? `\\[ ${alone[1]!.trim()} \\]` : latex;
};

/**
 * Nos *Schaum's Outline* a leitura da visão traz os rótulos "(a)", "(b)" no meio da frase; o divisor de subquestões só os
 * reconhece soltos no começo da linha. O enunciado (até a linha "Solution") ganha a mesma quebra que o perfil faz no texto
 * da camada.
 */
function statementLabelsOut(latex: string): string {
  const cut = latex.indexOf("\nSolution\n");
  return cut < 0 ? labelsOut(latex) : labelsOut(latex.slice(0, cut)) + latex.slice(cut);
}

/** A faixa de texto que o modelo devolveu com a conta solta, sem `$` ("\\frac{1}{2}", "x_1"): no texto corrido o pdflatex para em "Missing $". */
const MATH_OUTSIDE = /\\(?:frac|binom|bar|dots|cdots|cdot|sum|int|sqrt|sigma|mu|theta|leq|geq|times|infty|prod|lambda|alpha|beta)\b|[_^][{\w]/;
export function mathOutsideDollars(latex: string): string | null {
  const text = latex.replace(/\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(align|equation|gather|multline|eqnarray|displaymath|math)\*?\}[\s\S]*?\\end\{\1\*?\}/g, " ");
  return MATH_OUTSIDE.test(text) ? "a leitura trouxe a conta fora da matemática ($)" : null;
}

/** As aspas retas do modelo ("little") são atalho do babel em português e quebram a compilação: viram aspas de LaTeX. */
export const straightQuotes = (latex: string): string => latex.replace(/"([^"\n]{1,80})"/g, "``$1''").replace(/"/g, "''");

/**
 * O LaTeX do item que o perfil monta por faixas (`metadata.latexTemplate`, ver `book-guidorizzi-v1`): o texto exato da
 * camada com a leitura da visão no lugar de cada imagem de fórmula. Cada faixa lida passa pelas travas (compila, não é
 * uma frase do modelo, e na linha de prosa tem as palavras da página), e a que não passa fica com a reserva (`\fbox{?}`
 * na imagem, o texto da camada na linha), com o motivo. `null` quando o item não é montado por faixas.
 */
export function composeSegments(item: ScanItem): { readonly latex: string; readonly problems: readonly string[] } | null {
  const template = item.metadata["latexTemplate"];
  if (typeof template !== "string") return null;
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
  const fallbacks = list(item.metadata["visionFallbacks"]);
  const kinds = list(item.metadata["visionKinds"]);
  const texts = list(item.metadata["visionTexts"]);
  const sizes = list(item.metadata["visionSizes"]);
  const segments = item.mathResult?.segments;
  const problems: string[] = [];
  let missing = 0;
  const pieces = fallbacks.map((fallback, index) => {
    const candidate = segments?.[index];
    if (candidate === undefined || candidate.trim() === "") {
      missing++;
      return fallback;
    }
    const stripped = kinds[index] === "text" ? candidate : candidate.replace(LEADING_NUMBER, "");
    const raw = straightQuotes(circledNumbers(withLatexSymbols(modelLatex(stripped)))).trim();
    // O `modelLatex` escreve em destaque a linha que é só conta; no meio da frase a conta é do texto corrido.
    const display = /^\\\[\s*([\s\S]+?)\s*\\\]$/.exec(raw);
    const unwrapped = kinds[index] !== "display" && display ? `$${display[1]}$` : raw;
    // A leitura que é só a conta, sem `$`, entra entre `$` ANTES das travas: "\vec{F}" solto não passa por "fora de matemática".
    const cleaned = kinds[index] === "text" || /\$|\\\[|\\\(|\\begin\{(?:align|equation|gather|multline|eqnarray)/.test(unwrapped) ? unwrapped : `$${unwrapped}$`;
    const expected = (texts[index] ?? "") === "" ? null : texts[index]!;
    const problem =
      (kinds[index] === "text" || fitsImage(cleaned, sizes[index]) ? null : "a leitura é maior do que a imagem comporta: invenção") ??
      segmentProblem(cleaned, expected) ??
      (SEGMENT_META.test(cleaned) && !SEGMENT_META.test(expected ?? "") ? "a leitura é uma frase do modelo, não a fórmula" : null) ??
      digitalLatexProblem(cleaned) ??
      mathOutsideDollars(cleaned);
    if (problem !== null) {
      problems.push(`faixa ${index + 1}: ${problem}`);
      return fallback;
    }
    return kinds[index] === "display" ? asDisplay(cleaned) : cleaned;
  });
  if (missing > 0) problems.push(`${missing} faixa(s) sem leitura da visão: ficou o texto da camada ou a marca \\fbox{?}`);
  const joined = template.replace(new RegExp(`${VISION_OPEN}(\\d+)${VISION_CLOSE}`, "g"), (_, index: string) => pieces[Number(index)] ?? "");
  return { latex: item.kind === "QUESTION" && item.metadata["segmentPrompt"] === "schaum-formula" ? statementLabelsOut(joined) : joined, problems };
}

/**
 * As travas da captura do livro **digital** (a *Álgebra*; ver `digital-capture-guard.ts`) aplicadas ao
 * item: o que a pessoa revisou fica como ela deixou; a leitura da visão que não passa é descartada
 * **só aqui** (o item guardado não muda) e entra o LaTeX do perfil, ou o texto da camada escapado; e o
 * LaTeX do perfil que não compila também cede ao texto escapado, que compila.
 *
 * O texto é o que `contentLatex` e `questionLatex` usariam: a trava olha o mesmo LaTeX que vai entrar.
 */
export function guardDigital(item: ScanItem): DigitalGuarded {
  if (!isDigitalBook(item.metadata) || item.reviewedLatex !== null || item.reviewedText !== null) return { item, problems: [] };
  const question = item.kind === "QUESTION";
  const problems: string[] = [];
  let current = item;
  const profile = profileLatex(item);

  // A instrução do grupo vai na frente do enunciado: quando o perfil a leu com as peças dos parênteses
  // altos ("Simplificar: ⎛ ⎞"), o `pdflatex` recusa o caractere.
  const instruction = item.metadata["instruction"];
  if (question && typeof instruction === "string" && [...instruction].some(unsupportedChar)) {
    problems.push(`a instrução do exercício ("${instruction}") traz símbolos que o PDF não deu; entram como [?]`);
    current = { ...current, metadata: { ...current.metadata, instruction: withoutUnsupported(instruction) } };
  }

  const composed = composeSegments(item);
  if (composed !== null) {
    // Montado por faixas: o texto da camada com a leitura de cada faixa que valeu; não há leitura do item inteiro.
    problems.push(...composed.problems);
    current = { ...current, latex: composed.latex, mathResult: null };
  } else if (item.mathResult !== null) {
    const ready = withLatexSymbols(readyLatex(item) ?? "");
    // `numberless`: o perfil recortou a questão sem o rótulo ("Questão 3" fica de fora do recorte, e o número vai em
    // `originalLabel`), então a leitura da visão não abre com o número e a trava do número não se aplica.
    const reading = { ready, reference: { text: item.text, latex: item.latex }, number: item.metadata["numberless"] === 1 ? null : item.number, answerless: item.metadata["answerless"] === 1, strictCoverage: item.metadata["strictCoverage"] === 1, visionIsSource: item.metadata["visionIsSource"] === 1 };
    const loose = mathOutsideDollars(ready);
    const problem = (question ? questionReadingProblem(reading) : contentReadingProblem(reading)) ?? (loose === null ? null : { message: loose, soft: false });
    // `visionIsSource` (ANPEC): o texto da camada não lê a conta (símbolo ilegível, imagem), então a leitura que só destoa nos dígitos fica.
    if (problem !== null && problem.soft && (profile === null || item.metadata["visionIsSource"] === 1)) {
      // A leitura que a camada não confirma, sem LaTeX do perfil para pôr no lugar: o texto da camada é
      // a conta fora de ordem e piora o que a visão fez. Fica a leitura, marcada para a revisão.
      problems.push(`${problem.message}; a leitura da visão ficou, confira no recorte`);
    } else if (problem !== null) {
      problems.push(`${problem.message}; entrou ${profile === null ? "o texto da camada" : "o LaTeX do perfil"}`);
      current = { ...current, mathResult: null };
    }
  } else if (item.metadata["captureNeedsVision"] !== undefined || (!question && item.needsMath && profile === null)) {
    problems.push("a geometria do trecho não se explica e a visão não o leu: o texto da camada traz a conta fora de ordem, confira");
  }

  // O que entra agora (sem a leitura que caiu) tem de compilar: o LaTeX do perfil, ou o texto da camada escapado.
  if (current.mathResult === null) {
    // Os rótulos dos eixos que a camada põe no fim do enunciado não são texto do exercício.
    if (question) current = { ...current, text: withoutAxisLabels(current.text) };
    const fromProfile = profileLatex(current);
    if (fromProfile !== null) {
      const form = digitalLatexProblem(withLatexSymbols(fromProfile));
      if (form !== null) {
        problems.push(`o LaTeX que o perfil montou não compila (${form}); entrou o texto da camada escapado`);
        current = { ...current, latex: null };
      }
    }
    if (profileLatex(current) === null) {
      const form = digitalLatexProblem(escapeLatexText(current.text));
      if (form !== null) {
        // As peças dos parênteses altos (⎛ ⎜ ⎝) e o primo que a camada entrega: o texto escapado também não compilaria.
        problems.push(`o texto da camada não compila (${form}); os símbolos que o PDF não deu entram como [?]`);
        current = { ...current, text: withoutUnsupported(current.text) };
      }
    }
  }
  return { item: current, problems };
}

/** O motivo da questão da Geometría que entrou com a leitura da visão e não teve outro problema. */
export const GEOMETRIA_VISION_REVIEW =
  "lida pela IA num escaneado de baixa resolução: confira raízes, frações e expoentes contra a página";

/**
 * As travas da leitura por visão da *Geometría* (`geometria-capture-guard.ts`) aplicadas ao item: o que a pessoa revisou
 * fica como ela deixou; o que a visão escreveu além do recorte é **cortado** (o resto da leitura fica), e a leitura que
 * não compila, veio vazia ou é outro texto cai — **só aqui**, o item guardado não muda —, entrando o texto do OCR
 * escapado, que compila. Cada corte e cada queda diz o motivo: a questão ganha a tag `captura-revisar`, e o trecho de
 * teoria, a linha `% captura: <motivo> (p. N)`.
 */
export function guardGeometria(item: ScanItem): DigitalGuarded {
  if (!isGeometriaBook(item.metadata) || item.reviewedLatex !== null || item.reviewedText !== null) return { item, problems: [] };
  const question = item.kind === "QUESTION";
  const problems: string[] = [];
  let current = item;

  const review = item.metadata["captureReview"];
  if (question && typeof review === "string" && review !== "") problems.push(review);

  if (item.mathResult !== null) {
    const lines = item.metadata["visionLines"];
    const part = item.metadata["theoremPart"];
    const ctx: ReadingContext = {
      kind: question ? "question" : "content",
      ocr: item.text,
      part: typeof part === "string" ? part : null,
      lines: typeof lines === "number" ? lines : null,
      answerless: item.metadata["answerless"] === 1,
      number: question ? item.number : null,
    };
    const ready = withLatexSymbols(modelLatex(item.mathResult.latex)).trim();
    const cut = trimInvention(ready, ctx);
    const answer = question ? trimAnswer(cut.text, ctx) : { text: cut.text, problems: [] as string[] };
    problems.push(...cut.problems, ...answer.problems);
    const problem = readingProblem(answer.text, ctx);
    if (problem !== null && !problem.soft) {
      problems.push(`${problem.message}; entrou o texto do OCR`);
      current = { ...current, mathResult: null };
    } else {
      if (problem !== null) problems.push(problem.message);
      if (answer.text !== ready) current = { ...current, mathResult: { ...item.mathResult, latex: answer.text } };
    }
    // Decisão do dono (2026-12-06): no escaneado ruim da Geometría a visão erra raiz e fração sem que as travas vejam,
    // então toda questão que entra com a leitura da visão é marcada, mesmo sem outro motivo.
    if (question && current.mathResult !== null && problems.length === 0) problems.push(GEOMETRIA_VISION_REVIEW);
  } else if (item.needsMath || item.metadata["boxRead"] !== undefined || item.metadata["captureNeedsVision"] !== undefined) {
    problems.push(
      question
        ? "o item não tem a leitura da visão: entrou o texto do OCR, que perde as fórmulas e os símbolos, confira"
        : "trecho que só a visão lê (o OCR perde as fórmulas e os símbolos) e a visão não o leu: entrou o texto do OCR, confira",
    );
  }

  // O que entra agora (sem a leitura que caiu) tem de compilar: o texto do OCR escapado.
  if (current.mathResult === null) {
    const form = digitalLatexProblem(escapeLatexText(current.text));
    if (form !== null) {
      problems.push(`o texto do OCR não compila (${form}); os símbolos que o PDF não deu entram como [?]`);
      current = { ...current, text: withoutUnsupported(current.text) };
    }
  }
  return { item: current, problems };
}

/** As travas do livro do item: a da Geometría (OCR de um escaneado) ou a da Álgebra (PDF digital). */
const guardBook = (item: ScanItem): DigitalGuarded => (isGeometriaBook(item.metadata) ? guardGeometria(item) : guardDigital(item));

/** A linha de comentário que marca o trecho de teoria cuja captura precisa de revisão (teoria não tem tag). */
export const captureNote = (problems: readonly string[], page: number): string =>
  `% captura: ${problems.join("; ").replace(/\s+/g, " ")} (p. ${page})`;

/**
 * Teoria e nota: um parágrafo.
 *
 * O texto que emenda num item de teoria chega com o rótulo na frente — "1. Chama-se…" —, e o
 * rótulo é do nó; e chega com as palavras que o PDF imprime em negrito, que o corpo guarda (D76).
 * O LaTeX que a pessoa revisou fica como ela deixou.
 */
export function contentLatex(source: ScanItem): string {
  const body = contentLatexBody(source);
  // A nota da margem lateral (Stewart, Larson) entra no corpo na posição da página, marcada como nota: sem a marca ela se
  // confundiria com o parágrafo em que cai. O LaTeX que a pessoa revisou fica como ela deixou.
  if (source.metadata["digitalMargin"] === 1 && source.reviewedLatex === null && body !== "")
    return `\\begin{quote}\\small\\textbf{Nota de margem.} ${body}\\end{quote}`;
  return body;
}

function contentLatexBody(source: ScanItem): string {
  const { item } = guardBook(source);
  if (item.reviewedLatex !== null) return withLatexSymbols(item.reviewedLatex).trim();
  const leadLabel =
    typeof item.metadata["leadLabel"] === "string" ? item.metadata["leadLabel"] : null;
  const recognized = reviewedOrRecognized(item);
  if (recognized !== null)
    // O LaTeX do perfil tem a prosa escapada, e o negrito procura a frase como ela está nele.
    return markBold(
      withoutLeadLabel(recognized.trim(), leadLabel),
      boldPhrasesOf(item),
      readyLatex(item) === null ? escapeLatexText : (p) => p,
    );

  const lines = textOf(item).split("\n");
  const first = leadLabel === null ? (lines[0] ?? "") : withoutLeadLabel(lines[0] ?? "", leadLabel);
  return markBold(
    escapeLatexText(joinLines([first, ...lines.slice(1)])),
    boldPhrasesOf(item),
    escapeLatexText,
  );
}

const boldPhrasesOf = (item: ScanItem): readonly string[] => {
  const phrases = item.metadata["boldPhrases"];
  return Array.isArray(phrases)
    ? phrases.filter((phrase): phrase is string => typeof phrase === "string")
    : [];
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Tira o rótulo do começo — "1.", "\textbf{1.}", "{\bf 1.}" —, e só ele. */
function withoutLeadLabel(text: string, label: string | null): string {
  if (label === null) return text;
  // O número de quatro algarismos (vols. 9 e 10) vem com ou sem o espaço do milhar: "1 001." e "1001.".
  const escaped = escapeRegExp(label).replace(/^(\d) ?(\d{3})(?=\\\.)/, "$1 ?$2");
  const pattern = new RegExp(
    `^\\s*(?:\\\\textbf\\{\\s*|\\{\\\\bf\\s+)?${escaped}\\s*\\}?\\s*`,
  );
  // O modelo às vezes escreve o número dentro da conta — "$423.\frac{45}{4}$ cm" (vol. 9) —, e a
  // resposta ia ao acervo como "423.45/4": o rótulo sai também logo depois do "$" que abre.
  const insideMath = new RegExp(`^(\\s*\\$\\s*)${escaped}\\s*`);
  // O rótulo que o perfil põe sozinho na matemática: "$1)$ Simplificar…".
  const alone = new RegExp(`^\\s*\\$\\s*${escaped}\\s*\\$\\s*`);
  if (alone.test(text)) return text.replace(alone, "");
  return text.replace(pattern, "").replace(insideMath, "$1");
}

/**
 * As palavras em negrito, em `\textbf`, na ordem em que o livro as imprime.
 *
 * Cada uma marca a **próxima** ocorrência depois da anterior, fora da matemática: "proposição" é
 * negrito na definição e não nas dez vezes em que o parágrafo volta a usá-la.
 */
function markBold(
  latex: string,
  phrases: readonly string[],
  toLatex: (phrase: string) => string,
): string {
  let result = latex;
  let cursor = 0;
  for (const phrase of phrases) {
    const needle = toLatex(phrase);
    const pattern = new RegExp(`(?<!\\p{L})${escapeRegExp(needle)}(?!\\p{L})`, "gu");
    const masked = outsideMath(result);
    pattern.lastIndex = cursor;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(masked)) !== null) {
      if (!result.slice(0, match.index).endsWith("\\textbf{")) break;
    }
    if (match === null) continue;
    const at = match.index;
    result = `${result.slice(0, at)}\\textbf{${needle}}${result.slice(at + needle.length)}`;
    cursor = at + needle.length + "\\textbf{}".length;
  }
  return result;
}

/**
 * A Resposta que o livro imprime, em LaTeX (D77): sem o número — que é o da questão — e com as
 * figuras dela logo abaixo, na ordem do livro. Cada linha do gabarito é um item da resposta
 * ("a) …", "b) …"), e por isso as linhas viram parágrafos, e não uma frase corrida.
 */
export function answerLatex(source: ScanItem, figures: readonly ScanItem[]): string {
  /*
    A resposta que o próprio perfil leu da camada de texto (`metadata.profileAnswer`, os *Schaum's Outline*, em que a
    resposta é parte da varredura do livro): passa pelas travas do livro digital como a questão, e o LaTeX do perfil
    vale quando a visão não leu — sem ele, o texto da camada escapado perderia a conta.
  */
  const item = source.metadata["profileAnswer"] === 1 ? guardBook(source).item : source;
  const recognized = readyLatex(item) ?? (source.metadata["profileAnswer"] === 1 ? profileLatex(item) : null);
  const text =
    recognized !== null
      ? withoutLeadLabel(withLatexSymbols(recognized).trim(), item.originalLabel)
      : textOf(item)
          .split("\n")
          .map((line, index) =>
            escapeLatexText(index === 0 ? withoutLeadLabel(line, item.originalLabel) : line).trim(),
          )
          .filter((line) => line !== "")
          .join("\n\n");
  return [text.trim(), ...figures.map(figureLatex)].filter((piece) => piece !== "").join("\n\n");
}

/**
 * A letra da alternativa correta, quando a resposta é só ela: "d", "d)", "(d)" (D77).
 *
 * "a) 1, 2, 3 e 4." começa com letra e não é alternativa: é uma resposta com itens.
 */
export function answerLetter(item: ScanItem): string | null {
  const plain = withoutLeadLabel(
    (item.reviewedText ?? item.text).replace(/\s+/g, " ").trim(),
    item.originalLabel,
  ).trim();
  const match = /^\(?([a-e])\)?\.?$/i.exec(plain);
  return match ? match[1]!.toLowerCase() : null;
}

/** Onde a frase acaba: ponto ou dois-pontos, seguido de espaço ou do fim. */
const SENTENCE_END = /[.:](?=\s|$)/;

/**
 * A primeira frase: até o primeiro ponto ou dois-pontos seguido de espaço (D76).
 *
 * "2.5" e "(p, q, ...)" não terminam frase — o ponto não vem seguido de espaço. "Há expressões
 * como:" termina nos dois-pontos, porque o que vem depois é a lista.
 */
export function firstSentence(text: string): string {
  const paragraph = (text.split(/\n\s*\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  const end = SENTENCE_END.exec(paragraph);
  return end === null ? paragraph : paragraph.slice(0, end.index + 1);
}

const LATEX_SYMBOLS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(UNICODE_MATH).map(([char, command]) => [command, char])),
  "\\land": "∧",
  "\\lor": "∨",
  "\\lnot": "¬",
  "\\sim": "~",
  "\\to": "→",
  "\\le": "≤",
  "\\ge": "≥",
  "\\ne": "≠",
  "\\varnothing": "∅",
  "\\cdot": "·",
  "\\times": "×",
  "\\%": "%",
  "\\&": "&",
  "\\_": "_",
  "\\#": "#",
  "\\$": "$",
  "\\ldots": "...",
  "\\dots": "...",
  "\\infty": "∞",
  "\\pm": "±",
  // As letras gregas: o "α" do item 123 e o "Δ" do vértice (item 117) sumiam do título.
  "\\alpha": "α",
  "\\beta": "β",
  "\\gamma": "γ",
  "\\delta": "δ",
  "\\Delta": "Δ",
  "\\epsilon": "ε",
  "\\varepsilon": "ε",
  "\\theta": "θ",
  "\\lambda": "λ",
  "\\mu": "μ",
  "\\pi": "π",
  "\\rho": "ρ",
  "\\sigma": "σ",
  "\\Sigma": "Σ",
  "\\phi": "φ",
  "\\varphi": "φ",
  "\\omega": "ω",
  "\\Omega": "Ω",
};

/** O operador que se escreve colado no que nega: "~p", e não "~ p". */
const PREFIX_SYMBOLS = new Set(["\\sim", "\\neg", "\\lnot"]);

/**
 * O LaTeX em texto simples, para um título (D76): o símbolo vira o caractere — `\subset` vira ⊂ —,
 * e a formatação sai. Não é renderização; é o que cabe numa linha da árvore.
 */
export function latexToPlain(latex: string): string {
  // O nome do ambiente não é texto: `\begin{cases}` deixava "cases", e seis sistemas do exercício
  // 174 (p. 112) eram seis palavras que o PDF não tem — a conferência trocava o modelo pela camada.
  let text = latex.replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, " ");
  for (let i = 0; i < 5; i++) {
    const next = text.replace(
      /\\(?:textbf|textit|emph|text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g,
      "$1",
    );
    if (next === text) break;
    text = next;
  }
  // A fração como o livro a escreve numa linha: "−b/2a". Sem isto, `\frac{b}{a}` virava "ba".
  for (let i = 0; i < 5; i++) {
    const next = text.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2");
    if (next === text) break;
    text = next;
  }
  // O grau: "2^{\circ}" é "2°", e não "2∘".
  text = text.replace(/\^\s*\{?\s*\\circ\s*\}?/g, "°");
  text = text.replace(
    /\\mathbb\s*\{([NZQRC])\}/g,
    (_, letter: string) => LATEX_SYMBOLS[`\\mathbb{${letter}}`] ?? letter,
  );
  // A raiz, como a camada de texto do livro a escreve: "√f(x)", "3√f(x)".
  text = text.replace(
    /\\sqrt\s*(?:\[([^\]]*)\])?/g,
    (_, index: string | undefined) => `${index ?? ""}√`,
  );
  text = text.replace(/\\[A-Za-z]+|\\[%&_#$]/g, (command) => LATEX_SYMBOLS[command] ?? "");
  // O espaço que o comando deixava antes do argumento: "~ p" volta a ser "~p".
  for (const command of PREFIX_SYMBOLS) {
    const symbol = LATEX_SYMBOLS[command];
    if (symbol) text = text.replaceAll(`${symbol} `, symbol);
  }
  return text
    .replace(/\$+|\\\(|\\\)|\\\[|\\\]/g, "")
    .replace(/\*\*/g, "")
    .replace(/[{}^_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * O título que um título da proposta leva ao acervo (D76).
 *
 * - **Sem nome**, o item de teoria cujo parágrafo emenda no número: a primeira frase do texto que
 *   começa nele, já em LaTeX — o reconhecimento lê o ⊂ que a camada de texto perde.
 * - **Com nome e símbolo ilegível** ("Conectivo " seguido de um caractere da área privada): o
 *   título da camada de texto, com cada buraco preenchido pelo símbolo que o reconhecimento lê no
 *   mesmo lugar — a menos que a pessoa tenha mudado o título na revisão.
 */
export function headingTitle(item: ScanItem, leadPiece: string | null): string | null {
  if (item.title === null) {
    if (leadPiece === null) return null;
    const sentence = firstSentence(latexToPlain(leadPiece));
    return sentence === "" ? null : sentence;
  }
  const recognized = readyLatex(item);
  const editedByHand = item.title !== item.proposed.title;
  if (!hasUnreadableSymbol(item.title) || recognized === null || editedByHand) return item.title;
  return (
    fillUnreadable(
      item.title,
      latexToPlain(withoutLeadLabel(recognized.trim(), item.originalLabel)),
    ) ?? item.title
  );
}

/** O que pode ocupar um buraco: um símbolo curto, e nunca uma palavra. */
const SYMBOL_FILL = /^[^\sA-Za-zÀ-ÖØ-öø-ÿ0-9]{1,3}$/u;

/**
 * Preenche cada buraco do título com o que o reconhecimento lê entre as mesmas palavras.
 *
 * Quem manda é a camada de texto: ela acerta letra por letra, e o modelo de visão, diante de um
 * recorte de uma linha só, inventa — no vol. 1, um parágrafo inteiro depois de "Operações em ℤ".
 * Do reconhecimento sai só o símbolo, encaixado entre os vizinhos que os dois leem igual. Sem
 * encaixe exato, `null`: o título fica como estava.
 */
function fillUnreadable(title: string, recognized: string): string | null {
  const plain = recognized.replace(/\s+/g, " ");
  const pieces = title.split(UNREADABLE_CHAR);
  let cursor = 0;
  let result = "";
  for (const [index, piece] of pieces.entries()) {
    const known = piece.replace(/\s+/g, " ");
    const anchor = known.trim();
    const at = anchor === "" ? cursor : plain.indexOf(anchor, cursor);
    if (at < 0) return null;
    if (index > 0) {
      // O que o modelo lê entre o vizinho anterior e este — ou, no fim do título, o próximo termo.
      const between =
        anchor === ""
          ? (plain.slice(cursor).trim().split(" ")[0] ?? "")
          : plain.slice(cursor, at).trim();
      if (!SYMBOL_FILL.test(between)) return null;
      result += between;
    }
    result += known;
    cursor = at + anchor.length;
  }
  return result.replace(/\s+/g, " ").trim();
}

/**
 * O corpo do exemplo (D56): o texto **sem** o rótulo.
 *
 * Antes o rótulo entrava em negrito no meio do corpo da seção, porque era a única marca de que
 * ali começava um exemplo. Agora o rótulo é do nó, e repeti-lo no corpo diria a mesma coisa duas
 * vezes — na árvore e na primeira linha do texto.
 */
export function exampleBody(source: ScanItem): string {
  // O exemplo dos Schaum é montado por faixas como a questão: a leitura de cada faixa só entra se passar nas travas.
  const item = source.metadata["visionPrompt"] === "schaum-item" ? guardBook(source).item : source;
  const ready = reviewedOrRecognized(item);
  if (ready !== null) return ready.trim();

  const lines = textOf(item).split("\n");
  const first = stripLabel(lines[0] ?? "", item);
  return escapeLatexText(joinLines([first, ...lines.slice(1)]));
}

/**
 * Tira o rótulo do começo do texto — e **só** quando o rótulo existe.
 *
 * O padrão `palavra número` casa texto comum: "Sejam 2 e 3 os valores…" perderia as duas
 * primeiras palavras, no corpo e no título, sem ninguém notar. Quem autoriza o corte é o rótulo
 * que o perfil leu ("Exemplo 3"), não o formato da frase.
 */
function stripLabel(text: string, item: ScanItem): string {
  if (item.originalLabel === null) return text;
  const stripped = text.replace(LABEL_PREFIX, "");
  return stripped === text || stripped.trim() === "" ? text : stripped;
}

/**
 * A figura no LaTeX (D58, ADR 0005): `figure` com `[H]`, na posição em que o livro a tem.
 *
 * `[H]` e não `[htbp]` porque a figura do livro **pertence ao parágrafo** que a explica; deixá-la
 * flutuar para o alto da página desfaria justamente o que a importação preserva. A largura é a
 * fração que a figura ocupa na coluna do livro, medida na varredura.
 *
 * Sem arquivo — o recorte falhou, ou a varredura correu sem recortar — sai um aviso em vez de um
 * `\includegraphics` quebrado: um LaTeX que não compila é pior que uma figura que falta.
 */
export function figureLatex(item: ScanItem): string {
  const rows = item.metadata["tableRows"];
  const table =
    Array.isArray(rows) && rows.length > 0
      ? tableLatex(
          rows.map((row) => String(row).split("\t")),
          item,
        )
      : null;
  if (table !== null) return table;
  const name = item.metadata["figureLatexName"];
  const caption = (item.reviewedText ?? item.title ?? "").trim();
  const captionLine = caption === "" ? "" : `  \\caption{${escapeLatexText(caption)}}\n`;

  if (typeof name !== "string" || name === "") {
    return `% figura da página ${item.pageNumber} sem arquivo — recorte não gravado${caption === "" ? "" : `: ${caption}`}`;
  }

  return figureEnvironment(name, item.metadata["widthFraction"], captionLine);
}

/**
 * O ambiente `figure` que cita o arquivo do recorte: o mesmo texto das figuras do corpo e das questões do
 * livro (`figureLatex`), e das figuras que entram depois nas resoluções do livro de resoluções.
 * `widthFraction` é a fração da `\textwidth` que o desenho ocupava na página; fora de 0,15 a 1, ou ausente, vale 0,60.
 */
export function figureEnvironment(name: string, widthFraction: unknown, captionLine = ""): string {
  const fraction = Number(widthFraction);
  const width =
    Number.isFinite(fraction) && fraction > 0 ? Math.min(1, Math.max(0.15, fraction)) : 0.6;

  return [
    "\\begin{figure}[H]",
    "  \\centering",
    `  \\includegraphics[width=${width.toFixed(2)}\\textwidth]{${name}}`,
    captionLine.trimEnd(),
    "\\end{figure}",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * A tabela desenhada, em `tabular` (D78) — ou `null`, e a figura continua imagem.
 *
 * Do reconhecimento vem a forma — quantas linhas, quantas colunas — e o cabeçalho, que a camada de
 * texto não lê (o ∧, o ~ desenhados). Das linhas completas da grade, as células vêm da camada de
 * texto, que acerta cada uma: o modelo trocou um V por F na p. 17 do vol. 1. Se as duas grades
 * não batem, não há como saber qual célula é qual, e a imagem é o que não mente.
 */
function tableLatex(rows: readonly (readonly string[])[], item: ScanItem): string | null {
  const recognized = recognizedTable(readyLatex(item));
  const width = rows[0]?.length ?? 0;
  // Mesma forma, linha por linha: é o que deixa dizer que a célula (r, c) é a mesma nas duas.
  if (
    recognized === null ||
    recognized.length !== rows.length ||
    recognized.some((row) => row.length !== width)
  )
    return null;

  const merged = recognized.map((row, r) => {
    const text = rows[r]!;
    const complete = text.every((cell) => cell !== "");
    return row.map((cell, c) =>
      complete && !hasUnreadableSymbol(text[c]!) ? escapeLatexText(text[c]!) : cell.trim(),
    );
  });
  // As linhas incompletas no alto são o cabeçalho, que o livro separa com um fio.
  const head = rows.findIndex((row) => row.every((cell) => cell !== ""));
  const line = (cells: readonly string[]) => `${cells.join(" & ")} \\\\`;
  return [
    "\\begin{center}",
    `\\begin{tabular}{|${Array.from({ length: width }, () => "c").join("|")}|}`,
    "\\hline",
    ...merged.slice(0, Math.max(0, head)).map(line),
    ...(head > 0 ? ["\\hline"] : []),
    ...merged.slice(Math.max(0, head)).map(line),
    "\\hline",
    "\\end{tabular}",
    "\\end{center}",
  ].join("\n");
}

/** As células do `tabular` que o modelo devolveu, sem as linhas desenhadas. */
function recognizedTable(latex: string | null): string[][] | null {
  if (latex === null) return null;
  const body = /\\begin\{tabular\}\{[^}]*\}([\s\S]*?)\\end\{tabular\}/.exec(latex)?.[1];
  if (body === undefined) return null;
  return body
    .split(/\\\\/)
    .map((row) => row.replace(/\\hline|\\cline\{[^}]*\}/g, "").trim())
    .filter((row) => row !== "")
    .map((row) => row.split(/(?<!\\)&/));
}

/**
 * O trecho que um item de corpo (texto, nota, figura) deixa no corpo do nó, ou no enunciado da
 * questão. Um lugar só para a aprovação, que o acrescenta, e para apagar a importação, que o
 * procura para tirar (#249).
 */
export function bodyPieceLatex(item: ScanItem): string {
  if (item.kind === "FIGURE") return figureLatex(item);
  const { problems } = guardBook(item);
  // A teoria não tem tag: o motivo vai numa linha de comentário no LaTeX do nó, que só o editor mostra.
  return problems.length === 0 ? contentLatex(item) : `${captureNote(problems, item.pageNumber)}\n${contentLatex(item)}`;
}

/** Quanto do exemplo cabe numa linha da árvore sem empurrar o resto para fora. */
const TITLE_LENGTH = 60;

/**
 * O título do exemplo: o começo do próprio texto, sem o rótulo.
 *
 * "Exemplo 3" sozinho não diz qual dos 107 é. O começo do enunciado diz, e é o mesmo critério
 * que a árvore já usa para uma questão sem apelido.
 */
export function exampleTitle(item: ScanItem): string | null {
  const plain = stripLabel(textOf(item).replace(/\s+/g, " "), item).trim();
  if (plain === "") return null;
  return plain.length > TITLE_LENGTH ? `${plain.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : plain;
}

export interface QuestionLatex {
  readonly statementLatex: string;
  readonly options: readonly string[];
  /**
   * A resolução impressa no livro, quando o exercício vem com ela — vai para
   * `Question.solutionLatex`, que existe no acervo desde sempre e o scan nunca preenchia.
   *
   * O *Fundamentos* traz 82 exercícios resolvidos: enunciado, a palavra **Solução** em negrito, e
   * a conta. Sem separar, a resposta ia junto no enunciado e a questão entregava o gabarito a
   * quem fosse respondê-la.
   */
  readonly solutionLatex: string;
  /** O que o scan leu, antes de qualquer revisão — vai para `Question.originalLatex`. */
  readonly originalLatex: string;
}

/**
 * A linha que anuncia a resolução: a palavra sozinha, não a palavra no meio de uma frase.
 *
 * "Solução" isolada numa linha é marcação editorial; "a solução da equação é" é enunciado. Exigir
 * a linha inteira é o que separa as duas sem precisar de tipografia.
 */
const SOLUTION_MARKER = /^\s*(?:solu[çc][ãa]o|resolu[çc][ãa]o|solution)\s*:?\s*$/i;

/** O LaTeX do item sem a letra do rótulo no começo (só a do próprio item: "a) …" no item a). */
function withoutOwnLetter(latex: string | null, letter: string | null): string | null {
  if (latex === null || letter === null || !/^[a-z]$/.test(letter)) return latex;
  return latex.replace(new RegExp(`^\\s*(?:\\$\\s*\\(?${letter}\\)\\s*\\$|\\(?${letter}\\))\\s*`), "");
}

/**
 * O marcador que a visão (ou o perfil) deixa na frente do item: o círculo do livro (⓪ a ④, `$\circ$`, `\textcircled{k}`), a letra
 * ("b) ") ou o "(k)". Sai antes de o item ganhar a letra que a estrutura lhe deu.
 */
const ITEM_MARKER =
  /^\s*(?:\$?\\(?:odot|bigcirc|circledcirc|circ|ominus|oplus|otimes|Circle)\$?|\$?\\(?:textcircled|mathcircled)\{(?:\\scriptsize\s*)?[0-4a-e]\}\$?|[◎⊙○◯Ⓞ⓪①②③④]|\(?[a-e0-4]\))\s*/u;

/** O item que a visão escreveu como lista de um `\item` só. */
const SINGLE_LIST = /^\s*\\begin\{(itemize|enumerate)\}\s*\\item\s*(?:\[[^\]]*\])?\s*([\s\S]*?)\s*\\end\{\1\}\s*$/;

/**
 * O recorte do item às vezes pega a linha do item seguinte (a fração do "(b)" cai na altura do "(a)"): a leitura que abre o item
 * seguinte ("\n\nb) …") acaba o texto deste.
 */
export function cutAtNextItem(body: string, letter: string): string {
  const own = letter.charCodeAt(0);
  // A resolução que o recorte alcançou ("Solução:", "(0) Falso.") não é do item.
  const cue = /\n\s*(?:(?:Resolu[çc][ãa]o|Solu[çc][ãa]o)\s*:|\(?[0-4]\)\s*(?:Verdadeir|Fals))/.exec(body);
  const head = cue === null ? body : body.slice(0, cue.index);
  for (const found of head.matchAll(/\n\s*\$?\s*([a-e])\)\s/g)) {
    if ((found[1] ?? "a").charCodeAt(0) > own) return head.slice(0, found.index).trim();
  }
  // A letra igual ou anterior no começo de linha é a quebra do "(b)" citado no meio da frase ("os mesmos dados do item\n\nb) , temos").
  return head.replace(/\s*\n\s*(\$?\s*[a-e]\)\s)/g, " $1").trim();
}

/** O enunciado comum sem o primeiro item que o recorte pegou (a primeira linha do "a)" cai na altura da última do enunciado). */
export function cutStem(stem: string): string {
  const found = /\n\s*(?:\$?\s*[a-e]\)\s|[◎⊙○◯Ⓞ⓪①②③④]|\$?\\(?:odot|bigcirc|circledcirc|circ)\$?\s)/u.exec(stem);
  return (found === null ? stem : stem.slice(0, found.index)).trim();
}

/** "(a + b) é a redução…": a conta com as letras do gráfico entre parênteses não é marcador de item; vai para dentro de `$…$`. */
export function markerFreeGroups(body: string): string {
  return body
    .split(/(\$[^$]*\$)/)
    .map((piece, index) => (index % 2 === 1 ? piece : piece.replace(/\(\s*[a-e](?:\s*[+\-−–]\s*[a-e])+\s*\)/g, (group) => `$${group.replace(/\s*[−–]\s*/g, " - ").replace(/\s+/g, " ")}$`)))
    .join("");
}

/**
 * ANPEC (`metadata.stemOnly`): a questão guarda só o **enunciado comum** (as linhas antes do primeiro item), e cada item (⓪ a ④) é
 * lido pelo próprio recorte. O enunciado que o divisor de subquestões vê é o do pai e, depois dele, um parágrafo por item com a
 * **letra que a estrutura deu** (ADR 0025): a visão confunde o ⓪ com o ①, escreve o primeiro item como lista e junta o resto, e a
 * letra que ela põe não serve para dividir.
 */
function withItemParagraphs(item: ScanItem, children: readonly ScanItem[]): QuestionLatex {
  const stem = questionLatexOf(item, [], false);
  const parts = children.filter((child) => child.kind === "ITEM" && child.reviewState !== "REJECTED" && child.number !== null).sort((a, b) => a.sortOrder - b.sortOrder);
  const paragraphs = parts.map((child) => {
    const guarded = guardDigital(child).item;
    const ready = reviewedOrRecognized(guarded);
    const raw = ready === null ? escapeLatexText(joinLines(textOf(guarded).split("\n"))) : lettersOfMarks(ready);
    const own = (SINGLE_LIST.exec(raw)?.[2] ?? raw).replace(ITEM_MARKER, "").replace(ITEM_MARKER, "").trim();
    return `${child.number}) ${markerFreeGroups(cutAtNextItem(own, child.number ?? "a"))}`;
  });
  return { ...stem, statementLatex: [cutStem(stem.statementLatex), ...paragraphs].filter((piece) => piece.trim() !== "").join("\n\n") };
}

/**
 * Exercício ou questão: o enunciado, com os itens como `enumerate` de rótulo explícito
 * (`\item[a)]`, que compila sem pacote nenhum), e as alternativas separadas quando o tipo pede.
 */
export function questionLatex(
  item: ScanItem,
  children: readonly ScanItem[],
  wantsOptions: boolean,
): QuestionLatex {
  return item.metadata["stemOnly"] === 1 && children.some((child) => child.kind === "ITEM") ? withItemParagraphs(item, children) : questionLatexOf(item, children, wantsOptions);
}

function questionLatexOf(
  item: ScanItem,
  children: readonly ScanItem[],
  wantsOptions: boolean,
): QuestionLatex {
  const originalLatex = item.proposed.latex ?? escapeLatexText(item.proposed.text);
  /** Corta a resolução do texto: o que vem depois do marcador não é enunciado nem alternativa. */
  const splitSolution = (
    source: readonly string[],
  ): { readonly statement: string[]; readonly solution: string[] } => {
    const at = source.findIndex((line) => SOLUTION_MARKER.test(line));
    return at < 0
      ? { statement: [...source], solution: [] }
      : { statement: source.slice(0, at), solution: source.slice(at + 1) };
  };

  // Os itens estão dentro do texto do exercício (a região dele os contém).
  const items = children.filter(
    (child) => child.kind === "ITEM" && child.reviewState !== "REJECTED",
  );

  /*
    O texto revisado ou reconhecido também é cortado.

    Antes ele voltava inteiro, com a resolução dentro do enunciado — e é justamente neste livro que
    isso morde: a camada de texto perde os símbolos matemáticos, então quase todo exercício passa
    pelo reconhecimento de visão e cai neste ramo.

    E as alternativas também saem dele (#245). O ramo parava aqui com `options: []`: com modelo de
    visão, a questão de vestibular do Fundamentos era rebaixada a discursiva com as alternativas
    coladas no enunciado, e a do ENEM nascia de múltipla escolha com cinco alternativas vazias.

    As linhas se juntam com quebra, e não com `joinLines`: aquilo desfaz a hifenização do texto
    cru do PDF, e em LaTeX um `%` passaria a comentar o resto da questão e o `-` de fim de linha
    (um sinal de menos) sumiria.
  */
  const recognized = reviewedOrRecognized(item);
  // ANPEC 5ª ed.: a visão perdeu o "a)" dos itens; os ITEMs do perfil dizem onde cada um está.
  const ready =
    recognized !== null && item.reviewedLatex === null && item.metadata["visionIsSource"] === 1 && item.metadata["itemsApart"] !== 1
      ? items.length === 0
        ? itemizeLetterLists(recognized)
        : lettersFromItems(recognized, items.map((child) => child.text))
      : recognized;
  if (ready !== null) {
    const cortado = splitSolution(withoutOwnNumber(ready, item).split("\n"));
    let statement = cortado.statement;
    let options: string[] = [];

    /*
      O LaTeX pronto manda nas alternativas quando as traz. Os ITEMs vêm da camada de texto do
      PDF, que perde a matemática — o motivo de a questão ter passado pela visão: na aprovação do
      Fundamentos, o ITEM da questão 40 dizia "a) 28  9." onde o LaTeX reconhecido dizia
      "$2^8 - 9$". Eles só entram quando o LaTeX não trouxe alternativa nenhuma.
    */
    if (wantsOptions) {
      const inLatex = alternativesInLatex(statement);
      const fromItems = inLatex === null ? alternativesFromItems(items) : null;
      if (inLatex !== null) {
        options = inLatex.options;
        statement = inLatex.statement;
      } else if (fromItems !== null) {
        options = fromItems;
        statement = beforeFirstAlternative(statement);
      }
    }

    // ANPEC (`itemsApart`): o recorte da questão levou só o enunciado, e os itens foram lidos cada um no seu: o `enumerate` sai deles.
    const apart = item.metadata["itemsApart"] === 1 && !wantsOptions && items.length > 0;
    const enumerated = apart
      ? `\\begin{enumerate}\n${items
          .map((child) => {
            const body = reviewedOrRecognized(child) ?? escapeLatexText(joinLines(textOf(child).split("\n")));
            return `  \\item[${child.originalLabel ?? `${child.number ?? ""})`}] ${withoutItemMark(body)}`;
          })
          .join("\n")}\n\\end{enumerate}`
      : "";

    return {
      statementLatex: [statement.join("\n").trim(), enumerated].filter((part) => part !== "").join("\n").trim(),
      options,
      solutionLatex: cortado.solution.join("\n").trim(),
      originalLatex,
    };
  }

  const cortado = splitSolution(
    textOf(item)
      .split("\n")
      .filter((line) => !QUESTION_HEADER.test(line)),
  );
  let lines = cortado.statement;
  const solutionLatex =
    cortado.solution.length === 0 ? "" : escapeLatexText(joinLines(cortado.solution));
  if (lines[0]) lines[0] = lines[0].replace(EXERCISE_LABEL, "");

  // O enunciado é o que vem antes do primeiro item, e cada item vira um `\item`.
  const firstItemText = items[0]?.text.split("\n")[0];
  if (firstItemText) {
    const cut = lines.findIndex((line) => line.trim() === firstItemText.trim());
    if (cut >= 0) lines = lines.slice(0, cut);
    else if (firstItemText.trim().length >= 8) {
      // O texto da camada junta o enunciado e os itens num parágrafo só (a geometria não explicou a faixa): o primeiro item
      // abre no meio da linha, e o que vem antes dele é o enunciado. Sem este corte os itens ficavam duas vezes (o texto e o `enumerate`).
      const inside = lines.findIndex((line) => line.includes(firstItemText.trim()));
      if (inside >= 0) lines = [...lines.slice(0, inside), lines[inside]!.slice(0, lines[inside]!.indexOf(firstItemText.trim())).trimEnd()].filter((line, index, all) => index < all.length - 1 || line !== "");
    }
  }

  /*
    Numa questão de múltipla escolha, `a) b) c)` são **alternativas**, não subitens.

    O motor os reconhece como `ITEM` porque na página são a mesma coisa: letra, parêntese, recuo.
    Quem os separa é o tipo da questão — e o tipo, no Fundamentos, vem da zona. Sem esta parte, as
    359 questões de vestibular do volume nasciam `MULTIPLE_CHOICE` com zero alternativas, e o que
    deviam ser opções virava um `enumerate` dentro do enunciado: uma questão de alternativas que
    não tem alternativa nenhuma para marcar.
  */
  const fromItems = wantsOptions ? alternativesFromItems(items) : null;
  const asAlternatives = fromItems !== null;

  let options: string[] = [];
  if (fromItems !== null) {
    options = fromItems;
  } else if (wantsOptions) {
    const byLine = alternativesByLine(lines);
    if (byLine !== null) {
      options = byLine.parts.map((option) => escapeLatexText(joinLines(option)));
      lines = lines.slice(0, byLine.start);
    }
  }

  let statement = escapeLatexText(joinLines(lines));
  if (items.length > 0 && !asAlternatives) {
    const entries = items.map((child) => {
      const label = child.originalLabel ?? `${child.number ?? ""})`;
      // A leitura da visão do item abre com a letra que o `\item[a)]` já traz ("a) O saldo…"): ela não repete.
      const ready = withoutOwnLetter(reviewedOrRecognized(child), child.number);
      const body =
        ready ?? escapeLatexText(joinLines(textOf(child).split("\n")).replace(ITEM_LABEL, ""));
      // ANPEC: o LaTeX do perfil do item abre com a própria letra ("a) …"): o rótulo do `\\item[a)]` já a diz.
      return `  \\item[${label}] ${(item.metadata["visionIsSource"] === 1 ? withoutItemMark(body) : body).trim()}`;
    });
    statement = `${statement}\n\\begin{enumerate}\n${entries.join("\n")}\n\\end{enumerate}`;
  }

  return {
    statementLatex: statement.trim(),
    options,
    solutionLatex: solutionLatex.trim(),
    originalLatex,
  };
}

/*
  As alternativas, com as três formas em que o livro as imprime.

  - **Uma por linha**, cada uma um `ITEM`: o caso simples.
  - **Em duas colunas**, e a ordem de leitura sai intercalada: `a) c) e)` de uma coluna e `b) d)`
    da outra chegam como A,C,E,B,D. A ordem que vale é a da **letra**, não a da leitura — exigir
    a de leitura rejeitava 157 das 359 questões do volume, com as cinco alternativas presentes.
  - **Todas numa linha só** — "a) Ari; água b) Bruna; água c) Carlos; suco…" —, que o motor lê
    como **um** item. Por isso o texto de cada item é recortado pelas letras que ele contém.

  E fica o **primeiro** jogo completo. Quando o limite entre duas questões falha, as alternativas
  da seguinte grudam nesta, e as letras recomeçam: a–e, a–e de novo. O primeiro jogo, na ordem
  de leitura, é o desta questão.

  `null` quando os itens não formam um jogo completo (A, B, … sem buraco, pelo menos duas).
*/
function alternativesFromItems(items: readonly ScanItem[]): string[] | null {
  const firstRun: { readonly letter: string; readonly latex: string }[] = [];
  const seen = new Set<string>();
  collect: for (const child of items) {
    const ready = reviewedOrRecognized(child);
    const text = ready ?? joinLines(textOf(child).split("\n"));
    const marks = [...text.matchAll(INLINE_ALTERNATIVE)];
    for (const [index, mark] of marks.entries()) {
      const letter = (mark[1] ?? "").toUpperCase();
      if (seen.has(letter)) break collect;
      seen.add(letter);
      const start = (mark.index ?? 0) + mark[0].length;
      const end = marks[index + 1]?.index ?? text.length;
      const piece = text.slice(start, end).trim();
      firstRun.push({ letter, latex: ready === null ? escapeLatexText(piece) : piece });
    }
  }
  const complete =
    firstRun.length >= 2 &&
    [...firstRun.map((option) => option.letter)]
      .sort()
      .every((letter, index) => letter === letterAt(index));
  if (!complete) return null;
  return [...firstRun]
    .sort((a, b) => a.letter.localeCompare(b.letter))
    .map((option) => option.latex);
}

/**
 * O enunciado sem as alternativas: tudo antes do "a)" — no começo de uma linha ou no meio dela.
 *
 * Só é chamado quando as alternativas já foram achadas: sem elas, cortar no primeiro "a)" poderia
 * tirar do enunciado um subitem de uma questão discursiva.
 */
function beforeFirstAlternative(lines: readonly string[]): string[] {
  const masked = outsideMath(lines.join("\n")).split("\n");
  for (const [index, line] of lines.entries()) {
    const mark = [...(masked[index] ?? "").matchAll(INLINE_ALTERNATIVE)].find(
      (match) => match[1]?.toUpperCase() === "A",
    );
    if (mark === undefined) continue;
    const head = line.slice(0, mark.index ?? 0).trimEnd();
    return [...lines.slice(0, index), ...(head === "" ? [] : [head])];
  }
  return [...lines];
}

/**
 * As alternativas escritas no próprio LaTeX, quando não há `ITEM` que as traga — o reconhecimento
 * de visão devolve a questão inteira, alternativas inclusive.
 *
 * Primeiro as marcas `a) b) c)`, em sequência a partir do `a`, numa linha só ou uma por linha; se
 * não houver, a forma do ENEM, uma letra no começo de cada linha. O texto já é LaTeX: nada aqui é
 * escapado. `null` quando não há um jogo em sequência com pelo menos duas.
 */
function alternativesInLatex(
  lines: readonly string[],
): { readonly statement: string[]; readonly options: string[] } | null {
  const text = lines.join("\n");
  const marks = [...outsideMath(text).matchAll(INLINE_ALTERNATIVE)];
  const first = marks.findIndex((mark) => mark[1]?.toUpperCase() === "A");
  if (first >= 0) {
    const run: RegExpExecArray[] = [];
    for (const mark of marks.slice(first)) {
      if (mark[1]?.toUpperCase() !== letterAt(run.length)) break;
      run.push(mark);
    }
    if (run.length >= 2) {
      const options = run.map((mark, index) =>
        text.slice((mark.index ?? 0) + mark[0].length, run[index + 1]?.index ?? text.length).trim(),
      );
      return {
        statement: text
          .slice(0, run[0]?.index ?? 0)
          .trimEnd()
          .split("\n"),
        options,
      };
    }
  }

  const byLine = alternativesByLine(lines);
  if (byLine === null) return null;
  return {
    statement: lines.slice(0, byLine.start),
    options: byLine.parts.map((option) => option.join("\n").trim()),
  };
}

/**
 * As alternativas uma por linha, na forma do ENEM ("A texto"): a partir da linha do A, cada letra
 * seguinte abre uma alternativa, e o que não abre continua a anterior. Serve ao texto cru e ao
 * LaTeX; quem chama decide como juntar e se escapa. `null` sem ao menos duas.
 */
function alternativesByLine(
  lines: readonly string[],
): { readonly start: number; readonly parts: string[][] } | null {
  const start = lines.findIndex((line) => ALTERNATIVE.exec(line)?.[1]?.toUpperCase() === "A");
  if (start < 0) return null;
  const parts: string[][] = [];
  for (const line of lines.slice(start)) {
    const match = ALTERNATIVE.exec(line);
    // A sequência é conferida em maiúscula: o livro escolhe a caixa, a ordem A→E é a mesma.
    if (match && match[1]?.toUpperCase() === letterAt(parts.length)) parts.push([match[2] ?? ""]);
    else parts[parts.length - 1]?.push(line);
  }
  return parts.length >= 2 ? { start, parts } : null;
}

/** A letra da alternativa na posição `index`, em maiúscula: 0 → "A". */
const letterAt = (index: number): string => String.fromCharCode(65 + index);

/**
 * O LaTeX sem o número da própria questão no começo — "15. (FEI-SP) …" vira "(FEI-SP) …".
 *
 * O modelo de visão transcreve a linha inteira, rótulo incluído, e o rótulo já é do nó: repeti-lo
 * no enunciado diria o número duas vezes. Só o número **dela**, seguido de ponto ou parêntese —
 * "150 alunos" não é rótulo da questão 15.
 */
function withoutOwnNumber(latex: string, item: ScanItem): string {
  if (item.number === null) return latex;
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // O rótulo completo ("4.2.3." num livro em que o número do item é "3") sai antes do número curto.
  const label = item.originalLabel?.replace(/[.)]\s*$/, "") ?? "";
  if (label !== "" && label !== item.number) {
    const full = new RegExp(`^\\s*${escaped(label)}\\s*[.)]\\s*`);
    if (full.test(latex)) return latex.replace(full, "");
  }
  // Os livros de Álgebra Linear que imprimem o número sem ponto (Axler: "12 Give an example…") trazem o rótulo nu.
  const bare = item.metadata["visionPrompt"] === "alglin-teo-item" ? "|\\s+(?=[A-Z$\\\\])" : "";
  const own = new RegExp(`^\\s*${escaped(item.number)}(?:\\s*[.)]\\s*${bare})`);
  return latex.replace(own, "");
}

/** Os trechos de matemática do LaTeX: `$$…$$`, `$…$`, `\[…\]` e `\(…\)`. */
const MATH = /\$\$[\s\S]*?\$\$|\$(?:\\\$|[^$])*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g;

/**
 * O texto com a matemática apagada — cada caractere dela vira espaço, e o tamanho não muda.
 *
 * É onde se procuram as marcas de alternativa no LaTeX: "$(B^c \cup A)^c$" tem um "A)" que não é
 * alternativa, e na questão 43 do Fundamentos ele e o "B)" de "$n(A \cap B)$" formavam um falso
 * jogo A, B. Como o tamanho é o mesmo, os índices achados aqui valem no texto original.
 */
function outsideMath(latex: string): string {
  return latex.replace(MATH, (math) => math.replace(/[^\n]/g, " "));
}

/**
 * O LaTeX pronto com os símbolos Unicode trocados pelo comando (`UNICODE_MATH`).
 *
 * Dentro da matemática, o comando; fora dela, o comando entre `$`. O espaço depois do comando só
 * entra quando a letra seguinte colaria nele — "$a≤b$" vira "$a\\leq b$", e não "$a\\leqb$".
 */
export function withLatexSymbols(latex: string): string {
  const masked = outsideMath(latex);
  return latex.replace(UNICODE_MATH_CHARS, (char, index: number) => {
    const command = UNICODE_MATH[char] ?? char;
    if (masked[index] === char) return `$${command}$`;
    return /^[A-Za-z]/.test(latex[index + 1] ?? "") && command.startsWith("\\")
      ? `${command} `
      : command;
  });
}

/**
 * A resposta que o livro imprime no próprio item, depois de "R." (perfil `book-baldor-aritmetica-v1`).
 *
 * Na página, o enunciado e a resposta (em vermelho) dividem a linha: "Compro un reproductor… ¿cuánto
 * tenía? R. $800". O recorte que o reconhecimento lê traz os dois, e o LaTeX volta com eles juntos.
 * Aqui eles se separam: o enunciado vai ao enunciado, e o que vem depois do "R." vai à Resposta.
 *
 * O "R." tem as formas que a visão e o OCR dão: "R.", "\textbf{R.}", "$\mathbf{R.}$", e o "R" colado ao
 * resultado ("R1%", "R3<5"). A busca é **fora da matemática** (`outsideMath`), para que um "R." dentro
 * de "$…$" não corte a fórmula ao meio — o `$\textbf{R.}$` é desembrulhado antes. Devolve `null` quando
 * não há marca, e o chamador diz isso (a questão vai para "Com problema"), em vez de inventar a resposta.
 */
const WRAPPED_MARK = /\$\s*\\(?:textbf|mathbf|mathrm|text)\s*\{\s*R\s*\.?\s*\}\s*\$|\\(?:textbf|mathbf|mathrm|text)\s*\{\s*R\s*\.?\s*\}/g;
/**
 * O "R." que a visão escreve **dentro** da matemática, na frente da resposta: "$R. \frac{1}{2}$" ou
 * "$\mathbf{R.}\,2\frac{3}{40}$". A fração e o número misto da resposta puxam o "R." para dentro do
 * `$…$`, e a busca fora da matemática não o via: a resposta ficava no enunciado. Ele sai da fórmula, e a
 * resposta fica, entre `$`, depois dele. (Só com algo depois do "R." na fórmula: "$x = R.$" não muda.)
 */
const MARK_WORD = String.raw`(?:R\s*\.|\\(?:textbf|mathbf|mathrm|text)\s*\{\s*R\s*\.?\s*\})`;
const MARK_SPACING = String.raw`(?:\s*\\[,;:! ]|~)*`;
const MARK_STARTS_MATH = new RegExp(String.raw`^\s*${MARK_WORD}${MARK_SPACING}\s*(\S[\s\S]*)$`);
const MARK_IN_MATH = new RegExp(String.raw`^([\s\S]*?[\s}])${MARK_WORD}${MARK_SPACING}\s*(\S[\s\S]*)$`);

/** Tira o "R." de dentro de cada `$…$` que o traz, deixando a resposta entre `$` depois dele. */
function markOutOfMath(source: string): string {
  return source.replace(MATH, (span) => {
    if (!span.startsWith("$") || span.startsWith("$$")) return span;
    const inner = span.slice(1, -1);
    const first = MARK_STARTS_MATH.exec(inner);
    if (first) return ` R. $${first[1]!.trim()}$`;
    const middle = MARK_IN_MATH.exec(inner);
    return middle ? `$${middle[1]!.trim()}$ R. $${middle[2]!.trim()}$` : span;
  });
}
// Depois do "R.", o que a resposta pode começar: espaço, til, chave, colchete, %, dígito, $, ¿, (, sinal, comando, letra.
const BOOK_MARK = /(?:^|[\s—–~}-])(R\s?\.)(?=[\s~{[%\p{N}$¿(−\\-]|\p{L}|$)|(?:^|[\s—–-])(R)(?=\s?[\p{N}$<>=])/u;

function locateBookAnswer(source: string): { readonly statement: string; readonly answer: string } | null {
  const plain = markOutOfMath(source).replace(WRAPPED_MARK, " R. ");
  const masked = outsideMath(plain);
  const match = BOOK_MARK.exec(masked);
  if (!match) return null;
  const mark = match[1] ?? match[2] ?? "R";
  const start = match.index + match[0].length - mark.length;
  const statement = plain.slice(0, start).replace(/[\s—–-]+$/, "").trim();
  // O til e o espaço fino que a visão põe entre o "R." e a resposta ("R.~$\frac{3}{8}$") não são resposta.
  const answer = plain.slice(start + mark.length).replace(/^(?:\s|~|\\[,;:! ])+/, "").trim();
  return { statement, answer };
}

export function splitBookAnswer(source: string): { readonly statement: string; readonly answer: string } | null {
  const found = locateBookAnswer(source);
  return found === null || found.answer === "" || found.statement === "" ? null : found;
}

/**
 * O enunciado e a resposta de uma questão de livro que traz as duas coisas no mesmo item, com a
 * instrução comum do bloco na frente.
 *
 * Dois dados do perfil viajam em `metadata`, como `questionType` e `figureKind`:
 * - `instruction` — a frase que vale para todos os itens do bloco ("Hallar el m.c.d. de:"). É copiada
 *   para o **começo do enunciado de cada questão**, para que ela valha sozinha, fora do bloco;
 * - `answerMark` — o item traz "R." e a resposta vai depois dele.
 *
 * Sem nenhum dos dois, devolve o LaTeX como veio e nenhuma resposta: nada muda para os outros perfis.
 */
export function withBookParts(
  item: ScanItem,
  latex: QuestionLatex,
): { readonly latex: QuestionLatex; readonly answerLatex: string; readonly flag: string | null; readonly emptyStatement: boolean } {
  const instruction = typeof item.metadata["instruction"] === "string" ? item.metadata["instruction"].trim() : "";
  const wantsAnswer = typeof item.metadata["answerMark"] === "string";
  // Só o item que as travas da captura vigiam: o enunciado que sobra sem o "R." não pode ser vazio.
  const guarded = item.metadata["captureGuard"] !== undefined;
  // O livro digital (Álgebra) também não aprova o enunciado vazio, mas não separa o "R.": ele não o imprime.
  const watched = guarded || isDigitalBook(item.metadata) || isGeometriaBook(item.metadata);
  // O bloco que o perfil deu como sem respostas, mas em que a visão (que passou nas travas) leu um "R.":
  // a resposta é separada do mesmo jeito, e o item sem "R." fica como está, sem aviso.
  const lenient = guarded && !wantsAnswer && item.mathResult !== null;
  if (instruction === "" && !wantsAnswer && !lenient) return { latex, answerLatex: "", flag: null, emptyStatement: watched && isEmptyStatement(latex.statementLatex) };

  let statement = latex.statementLatex;
  let answerLatex = "";
  let flag: string | null = null;
  if (wantsAnswer || lenient) {
    const split = splitBookAnswer(statement);
    if (split) {
      statement = split.statement;
      answerLatex = split.answer;
    } else if (wantsAnswer) flag = 'o item tem "R." mas a resposta não pôde ser separada do enunciado: confira';
  }
  // Sem enunciado antes do "R.": o texto é só a resposta (o número já saiu), e não há o que aprovar.
  const emptyStatement = watched && (isEmptyStatement(statement) || (!answerLatex && (locateBookAnswer(statement)?.statement ?? "x") === ""));
  if (instruction !== "") statement = `${escapeLatexText(instruction)} ${statement}`.trim();
  return { latex: { ...latex, statementLatex: statement }, answerLatex, flag, emptyStatement };
}

/**
 * O enunciado vazio, ou só o número do item ("4.", "$19.$"): o recorte não trouxe o texto, ou a visão
 * pôs tudo dentro do "R.". A figura do exercício não conta aqui: ela entra depois, e este é o texto.
 */
export function isEmptyStatement(statement: string): boolean {
  return /^(?:(?:\d ?\d{3}|\d{1,3})[.)])?$/.test(statement.replace(/\\(?:textbf|mathbf|mathrm|text)|[\s${}]/g, ""));
}
