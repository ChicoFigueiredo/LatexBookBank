/**
 * Avaliador numérico pequeno para a Saída do motor e a resposta do livro (unicode ou LaTeX simples).
 * Só reais: o que sai dos reais (raiz de negativo, divisão por zero, estouro) não se avalia, e a regra
 * que dependia disso não aceita nada.
 */

const SUPERSCRIPT: Readonly<Record<string, string>> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "⁻": "-",
  "⁺": "+",
  ⁿ: "n",
};

const GROUP = String.raw`((?:[^{}]|\{[^{}]*\})*)`;
const FRACTION = new RegExp(String.raw`\\[dt]?frac\s*\{${GROUP}\}\s*\{${GROUP}\}`, "g");
const ROOT = new RegExp(String.raw`\\sqrt\s*\{${GROUP}\}`, "g");
const ROMAN = /\\(?:mathrm|text|textrm|operatorname|mathit)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;

const COMMANDS: readonly (readonly [string, string])[] = [
  ["\\times", "*"],
  ["\\cdot", "*"],
  ["\\pi", "π"],
  ["\\circ", "°"],
  ["\\%", "%"],
  ["\\approx", "≈"],
  ["\\pm", "±"],
  ["\\mu", "µ"],
  ["\\Omega", "Ω"],
  ["\\infty", "∞"],
];

function fromLatex(latex: string): string {
  let s = latex
    .replaceAll("{,}", ",")
    .replace(/\\(left|right|displaystyle|,|;|:|!|quad|qquad)(?![A-Za-z])|\\[,;:! ]/g, " ");
  // Frações e raízes aninhadas: de dentro para fora.
  for (let pass = 0; pass < 6; pass += 1) {
    s = s.replace(FRACTION, "(($1)/($2))").replace(ROOT, "√($1)").replace(ROMAN, " $1 ");
  }
  for (const [command, plain] of COMMANDS) s = s.replaceAll(command, plain);
  return s
    .replace(/\^\s*°/g, "°")
    .replaceAll("^{°}", "°")
    .replace(/\^\{([^{}]*)\}/g, "^($1)")
    .replace(/_\{([^{}]*)\}/g, "_$1")
    .replace(/\\([A-Za-z]+)/g, " $1 ")
    .replaceAll("{", "(")
    .replaceAll("}", ")")
    .replaceAll("$", "");
}

/** As escritas equivalentes de um mesmo texto, numa só. */
export function normalizeMath(text: string): string {
  return fromLatex(text)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺ⁿ]+/g, (run) => `^(${[...run].map((c) => SUPERSCRIPT[c]).join("")})`)
    .replace(/[−–]/g, "-")
    .replace(/[·×⋅]/g, "*")
    .replaceAll("÷", "/")
    .replaceAll("μ", "µ")
    .trim();
}

function gamma(x: number): number {
  if (Number.isInteger(x)) {
    if (x <= 0 || x > 171) throw new Unreadable();
    let product = 1;
    for (let n = 2; n < x; n += 1) product *= n;
    return product;
  }
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  // Lanczos (g = 7).
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  const z = x - 1;
  const t = z + 7.5;
  const sum = c.slice(1).reduce((acc, k, i) => acc + k / (z + i + 1), c[0] as number);
  return Math.sqrt(2 * Math.PI) * t ** (z + 0.5) * Math.exp(-t) * sum;
}

const FUNCTIONS: Readonly<Record<string, (x: number) => number>> = {
  sqrt: Math.sqrt,
  raiz: Math.sqrt,
  sin: Math.sin,
  sen: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  tg: Math.tan,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
  abs: Math.abs,
  arctan: Math.atan,
  arctg: Math.atan,
  atan: Math.atan,
  arcsin: Math.asin,
  arcsen: Math.asin,
  asin: Math.asin,
  arccos: Math.acos,
  acos: Math.acos,
  sinh: Math.sinh,
  cosh: Math.cosh,
  senh: Math.sinh,
  tanh: Math.tanh,
  sec: (x) => 1 / Math.cos(x),
  csc: (x) => 1 / Math.sin(x),
  cossec: (x) => 1 / Math.sin(x),
  cot: (x) => 1 / Math.tan(x),
  cotg: (x) => 1 / Math.tan(x),
  cbrt: Math.cbrt,
  factorial: (x) => gamma(x + 1),
};

export const isFunctionName = (name: string): boolean => Object.hasOwn(FUNCTIONS, name);

class Unreadable extends Error {}

interface Token {
  readonly kind: "number" | "function" | "name" | "symbol" | "end";
  readonly text: string;
}

const TOKEN = /\s*(?:(\d+(?:[.,]\d+)?)|([A-Za-zÀ-ÿα-ωΑ-ΩℓℏµΩ]\d*(?:_[\p{L}\p{N}_]+)?'*)|(\S))/uy;
const WORD = /\s*([A-Za-z]+)/y;

function tokens(source: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < source.length) {
    TOKEN.lastIndex = i;
    const match = TOKEN.exec(source);
    if (match === null) break;
    let end = TOKEN.lastIndex;
    if (match[1] !== undefined) out.push({ kind: "number", text: match[1].replace(",", ".") });
    else if (match[2] !== undefined) {
      WORD.lastIndex = i;
      const word = WORD.exec(source)?.[1];
      if (word !== undefined && isFunctionName(word)) {
        out.push({ kind: "function", text: word });
        end = WORD.lastIndex;
      } else out.push({ kind: "name", text: match[2] });
    } else out.push({ kind: "symbol", text: match[3] as string });
    i = end;
  }
  return out;
}

const finite = (value: number): number => {
  if (!Number.isFinite(value)) throw new Unreadable();
  return value;
};

class Parser {
  private index = 0;
  readonly variables = new Set<string>();

  constructor(
    private readonly list: readonly Token[],
    private readonly valueOf: (name: string) => number,
  ) {}

  get done(): boolean {
    return this.index === this.list.length;
  }

  private peek(): Token {
    return this.list[this.index] ?? { kind: "end", text: "" };
  }

  private take(expected?: string): Token {
    const token = this.peek();
    if (token.kind === "end" || (expected !== undefined && token.text !== expected))
      throw new Unreadable();
    this.index += 1;
    return token;
  }

  expression(): number {
    let value = this.term();
    while (this.peek().text === "+" || this.peek().text === "-") {
      const operator = this.take().text;
      const right = this.term();
      value = finite(operator === "+" ? value + right : value - right);
    }
    return value;
  }

  private term(): number {
    let value = this.unary();
    for (;;) {
      const next = this.peek();
      if (next.text === "*" || next.text === "/") {
        this.take();
        const right = this.unary();
        value = finite(next.text === "*" ? value * right : value / right);
      } else if (
        next.kind === "number" ||
        next.kind === "name" ||
        next.kind === "function" ||
        ["(", "√", "∛", "π", "["].includes(next.text)
      ) {
        value = finite(value * this.power());
      } else return value;
    }
  }

  private unary(): number {
    if (this.peek().text === "-") {
      this.take();
      return -this.unary();
    }
    if (this.peek().text === "+") {
      this.take();
      return this.unary();
    }
    return this.power();
  }

  private power(): number {
    const base = this.postfix();
    if (this.peek().text !== "^") return base;
    this.take();
    const exponent = this.unary();
    if (Math.abs(exponent) > 400) throw new Unreadable();
    return finite(base ** exponent);
  }

  private postfix(): number {
    let value = this.atom();
    while (this.peek().text === "!" || this.peek().text === "%") {
      value = finite(this.take().text === "!" ? gamma(value + 1) : value / 100);
    }
    return value;
  }

  private atom(): number {
    const { kind, text } = this.take();
    if (kind === "number") return finite(Number(text));
    if (kind === "function") {
      let exponent = 1;
      if (this.peek().text === "^") {
        this.take();
        exponent = this.atom();
      }
      const argument = this.peek().text === "(" ? this.atom() : this.unary();
      const apply = FUNCTIONS[text] as (x: number) => number;
      return finite(finite(apply(argument)) ** exponent);
    }
    if (text === "(" || text === "[") {
      const value = this.expression();
      this.take(text === "(" ? ")" : "]");
      return value;
    }
    if (text === "√") return finite(Math.sqrt(this.power()));
    if (text === "∛") return finite(Math.cbrt(this.power()));
    if (text === "|") {
      const value = this.expression();
      this.take("|");
      return Math.abs(value);
    }
    if (text === "π") return Math.PI;
    if (kind === "name") {
      if (text === "e") return Math.E;
      if (text === "i") throw new Unreadable(); // unidade imaginária
      this.variables.add(text);
      return this.valueOf(text);
    }
    throw new Unreadable();
  }
}

export interface Evaluation {
  readonly value: number;
  readonly variables: ReadonlySet<string>;
}

/** O valor da expressão, com cada variável livre valendo `valueOf(nome)`; `null` se não der para ler. */
export function evaluate(
  expression: string,
  valueOf: (name: string) => number = () => 1.5,
): Evaluation | null {
  const parser = new Parser(tokens(expression), valueOf);
  try {
    const value = parser.expression();
    return parser.done ? { value, variables: parser.variables } : null;
  } catch (error) {
    if (error instanceof Unreadable || error instanceof RangeError) return null;
    throw error;
  }
}
