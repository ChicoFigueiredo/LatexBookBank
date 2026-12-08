/**
 * A Convenção numérica do livro (CONTEXT.md, ADR 0018): qual sinal separa os decimais e qual separa
 * os milhares. O perfil do Math Derive (`pt-BR-escolar`) lê a vírgula como decimal e o ponto como
 * milhar e **não dá erro** quando o livro diz o contrário: `2.125` vira 2125 e `10,000` vira 10. Por
 * isso a tradução é feita aqui, por código, antes de qualquer número ir ao motor, e nunca pela IA.
 *
 * O destino é sempre o mesmo: vírgula decimal e nenhum separador de milhar (`1.000,5` → `1000,5`).
 * Número que a convenção do livro não explica (`3.14` num livro de ponto-milhar, `1,5` num de
 * vírgula-milhar) não é adivinhado: vira **ambíguo**, e a célula que o contém é uma divergência de
 * transcrição, não uma Saída errada que passaria calada.
 */

export type DecimalSeparator = "," | ".";
export type ThousandsSeparator = "." | "," | " " | "";

export interface NumericConvention {
  readonly decimal: DecimalSeparator;
  /** Vazio: o livro não usa separador de milhar. */
  readonly thousands: ThousandsSeparator;
}

/** Os livros brasileiros: 2,5 e 10.000. */
export const BRAZILIAN_CONVENTION: NumericConvention = { decimal: ",", thousands: "." };

export function isDecimalSeparator(value: string): value is DecimalSeparator {
  return value === "," || value === ".";
}

export function isThousandsSeparator(value: string): value is ThousandsSeparator {
  return value === "." || value === "," || value === " " || value === "";
}

/**
 * O que está gravado no livro (duas colunas de texto) como convenção; valor fora do vocabulário
 * volta ao brasileiro.
 */
export function conventionOf(decimal: string, thousands: string): NumericConvention {
  if (!isDecimalSeparator(decimal) || !isThousandsSeparator(thousands) || decimal === thousands) {
    return BRAZILIAN_CONVENTION;
  }
  return { decimal, thousands };
}

export interface ConvertedNumbers {
  readonly text: string;
  /** Os números que a convenção não explica, como estavam. Vazio quando tudo foi traduzido. */
  readonly ambiguous: readonly string[];
}

/**
 * Um número com separadores: dígitos e, uma ou mais vezes, `.` ou `,` seguido de dígitos. Sem
 * letra, dígito nem separador colado antes ou depois: `x1.5` e `cap01.t1` não são números.
 */
const NUMBER = /(?<![\p{L}\p{N}_.,])\d+(?:[.,]\d+)+(?![\p{L}\p{N}_])/gu;
/** O LaTeX escreve a vírgula decimal como `{,}` para o TeX não pôr espaço depois dela. */
const LATEX_COMMA = /(\d)\{,\}(\d)/g;

interface Reading {
  readonly digits: string;
  readonly decimals: string | null;
}

/** Lê `token` pela convenção; `null` quando ela não o explica. */
function read(token: string, convention: NumericConvention): Reading | null {
  const parts: string[] = [];
  const separators: string[] = [];
  let current = "";
  for (const ch of token) {
    if (ch === "." || ch === ",") {
      parts.push(current);
      separators.push(ch);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);

  const decimalAt = separators.flatMap((s, i) => (s === convention.decimal ? [i] : []));
  const others = separators.filter((s) => s !== convention.decimal);

  if (others.some((s) => s !== convention.thousands)) return null;
  // O decimal, se houver, é o último separador e aparece uma vez.
  if (decimalAt.length > 1) return null;
  if (decimalAt.length === 1 && decimalAt[0] !== separators.length - 1) return null;

  const integerParts = decimalAt.length === 1 ? parts.slice(0, -1) : parts;
  const decimals = decimalAt.length === 1 ? (parts[parts.length - 1] as string) : null;

  if (integerParts.length > 1) {
    // Milhar: o primeiro grupo tem de 1 a 3 dígitos e os demais, exatamente 3.
    const [first, ...rest] = integerParts as [string, ...string[]];
    if (first.length > 3 || rest.some((group) => group.length !== 3)) return null;
  }
  return { digits: integerParts.join(""), decimals };
}

/**
 * Traduz os números de `text` da convenção do livro para a do Math Derive. `latex` escreve o
 * decimal como `{,}` (e lê `{,}` na entrada). Texto sem número com separador passa intacto.
 */
export function convertNumbers(
  text: string,
  convention: NumericConvention,
  options: { readonly latex?: boolean } = {},
): ConvertedNumbers {
  const latex = options.latex === true;
  const source = latex ? text.replace(LATEX_COMMA, "$1,$2") : text;
  const ambiguous: string[] = [];
  const converted = source.replace(NUMBER, (token) => {
    const reading = read(token, convention);
    if (reading === null) {
      ambiguous.push(token);
      return token;
    }
    if (reading.decimals === null) return reading.digits;
    return `${reading.digits}${latex ? "{,}" : ","}${reading.decimals}`;
  });
  return { text: converted, ambiguous };
}
