/**
 * Conserto de LaTeX lido pela visão: os defeitos que se repetem e que têm conserto sem inventar
 * conteúdo. Na varredura do Solucionario do Larson (10.400 resoluções compiladas com o `pdflatex`),
 * 100 falharam, e 3 em cada 4 por estas causas:
 *
 * - `\left` sem `\right` (ou o contrário): "Missing \right. inserted" e "Extra \right.", 41 casos;
 * - tabela com mais células que colunas no cabeçalho do `tabular`: "Extra alignment tab", 30 casos;
 * - `&` solto fora de uma tabela: "Misplaced alignment tab character &", 2 casos.
 *
 * Em vez de descartar a leitura (e cair no texto da página, com os símbolos perdidos), o conserto
 * mantém o que a visão leu e tira só o que não fecha. Cada conserto é determinístico e não toca em
 * LaTeX que já está certo.
 */

/** Os ambientes em que o `&` é separador de célula. */
const ALIGNED = new Set([
  "tabular", "tabular*", "array", "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
  "cases", "align", "align*", "aligned", "alignat", "alignat*", "alignedat", "eqnarray", "eqnarray*", "split", "gather", "gathered", "flalign", "flalign*",
]);

/** O `\left` e o `\right` de uma fórmula que não se fecham saem (junto do `.` que serviria de delimitador invisível). */
function repairDelimiters(latex: string): string {
  const lefts = (latex.match(/\\left(?![A-Za-z])/g) ?? []).length;
  const rights = (latex.match(/\\right(?![A-Za-z])/g) ?? []).length;
  if (lefts === rights) return latex;
  return latex.replace(/\\(?:left|right)(?![A-Za-z])\s*\.?/g, "");
}

/** As colunas que um cabeçalho de `tabular` ou `array` declara (`{|c|c|p{2cm}|}` tem 3). */
function columnsOf(spec: string): number {
  let count = 0;
  let depth = 0;
  for (let i = 0; i < spec.length; i++) {
    const char = spec[i]!;
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (depth === 0 && /[clrpmbX]/.test(char)) count++;
    else if (depth === 0 && (char === "@" || char === "!" || char === ">" || char === "<")) {
      // `@{…}`, `!{…}`, `>{…}` e `<{…}` levam um argumento que não é coluna.
      let skip = 0;
      let j = i + 1;
      if (spec[j] === "{") {
        for (; j < spec.length; j++) {
          if (spec[j] === "{") skip++;
          else if (spec[j] === "}" && --skip === 0) break;
        }
        i = j;
      }
    }
  }
  return count;
}

/** Quantas células a linha mais larga do corpo tem (o `&` escapado não conta). */
function widestRow(body: string): number {
  let widest = 1;
  for (const row of body.split(/\\\\/)) {
    const cells = row.replace(/\\&/g, "").split("&").length;
    if (cells > widest) widest = cells;
  }
  return widest;
}

/** O cabeçalho do `tabular`/`array` com menos colunas que a linha mais larga ganha as que faltam. */
function repairTables(latex: string): string {
  return latex.replace(
    /\\begin\{(tabular|array)\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}([\s\S]*?)\\end\{\1\}/g,
    (whole, name: string, spec: string, body: string) => {
      const declared = columnsOf(spec);
      const needed = widestRow(body);
      if (declared >= needed) return whole;
      const bars = spec.trimStart().startsWith("|");
      const extra = Array.from({ length: needed - declared }, () => (bars ? "c|" : "c")).join("");
      return `\\begin{${name}}{${spec}${extra}}${body}\\end{${name}}`;
    },
  );
}

/** O `&` fora de um ambiente que o usa vira `\&`. */
function repairStrayAmpersands(latex: string): string {
  const stack: string[] = [];
  let out = "";
  let i = 0;
  while (i < latex.length) {
    const rest = latex.slice(i);
    const token = /^\\(begin|end)\{([A-Za-z*]+)\}/.exec(rest);
    if (token) {
      if (token[1] === "begin") stack.push(token[2]!);
      else stack.pop();
      out += token[0];
      i += token[0].length;
      continue;
    }
    const char = latex[i]!;
    if (char === "\\") {
      out += rest.slice(0, 2);
      i += 2;
      continue;
    }
    if (char === "&" && !stack.some((name) => ALIGNED.has(name))) out += "\\&";
    else out += char;
    i++;
  }
  return out;
}

/** Os delimitadores de cada ambiente de matriz, para escrevê-la como `array` quando ela passa do limite de colunas. */
const MATRIX_FENCES: Readonly<Record<string, readonly [string, string]>> = {
  matrix: ["", ""],
  pmatrix: ["\\left(", "\\right)"],
  bmatrix: ["\\left[", "\\right]"],
  Bmatrix: ["\\left\\{", "\\right\\}"],
  vmatrix: ["\\left|", "\\right|"],
  Vmatrix: ["\\left\\|", "\\right\\|"],
};

/** O `amsmath` só aceita 10 colunas numa matriz ("Extra alignment tab"): o sistema `x + y + … = 0` lido como matriz passa disso. */
const MAX_MATRIX_COLUMNS = 10;

function repairWideMatrices(latex: string): string {
  return latex.replace(/\\begin\{(matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix)\}([\s\S]*?)\\end\{\1\}/g, (whole, name: string, body: string) => {
    const columns = Math.max(...body.split("\\\\").map((row) => (row.match(/(?<!\\)&/g) ?? []).length + 1));
    if (columns <= MAX_MATRIX_COLUMNS) return whole;
    const [open, close] = MATRIX_FENCES[name]!;
    return `${open}\\begin{array}{${"c".repeat(columns)}}${body}\\end{array}${close}`;
  });
}

/** Conserta o que tem conserto e devolve o LaTeX como está quando não há o que consertar. */
export function repairLatex(latex: string): string {
  return repairStrayAmpersands(repairTables(repairWideMatrices(repairDelimiters(latex))));
}
