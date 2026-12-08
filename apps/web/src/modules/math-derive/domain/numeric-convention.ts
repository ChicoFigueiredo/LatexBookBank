/**
 * A Convenção numérica do livro (CONTEXT.md, ADR 0018): qual sinal separa os decimais e qual separa
 * os milhares. O Math Derive lê os números por um Perfil de Notação (#94 do Math Derive): o
 * `pt-BR-escolar` lê `2.125` como 2125 e `10,000` como 10 **sem dar erro**, e o `en-US-highschool` (ponto
 * decimal, como o Larson) lê `2.125` como 2,125 e recusa `1,000`. Por isso a Convenção do livro
 * escolhe o perfil, e este código tira o separador de milhar e confere o resto, antes de qualquer
 * número ir ao motor. Nunca a IA.
 *
 * O decimal fica como o livro o escreve (é o do perfil); o milhar sai (`1.000,5` → `1000,5`, `10,000`
 * → `10000`). Número que a convenção do livro não explica (`3.14` num livro de ponto-milhar, `1,5`
 * num de vírgula-milhar) não é adivinhado: vira **ambíguo**, e a célula que o contém é uma divergência
 * de transcrição, não uma Saída errada que passaria calada.
 */

export type DecimalSeparator = "," | ".";
export type ThousandsSeparator = "." | "," | " " | "";

export interface NumericConvention {
  readonly decimal: DecimalSeparator;
  /** Vazio: o livro não usa separador de milhar. */
  readonly thousands: ThousandsSeparator;
}

/** O perfil do motor para os números deste livro: o decimal do livro escolhe. */
export function profileOf(convention: NumericConvention): "pt-BR-escolar" | "en-US-highschool" {
  return convention.decimal === "." ? "en-US-highschool" : "pt-BR-escolar";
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
 * Tira o separador de milhar dos números de `text` e confere o decimal pela convenção do livro. No
 * LaTeX de um livro de vírgula decimal, o decimal é `{,}` (lido e escrito assim). Texto sem número
 * com separador passa intacto.
 */
export function convertNumbers(
  text: string,
  convention: NumericConvention,
  options: { readonly latex?: boolean } = {},
): ConvertedNumbers {
  const latex = options.latex === true;
  const source = latex && convention.decimal === "," ? text.replace(LATEX_COMMA, "$1,$2") : text;
  const ambiguous: string[] = [];
  const converted = source.replace(NUMBER, (token) => {
    const reading = read(token, convention);
    if (reading === null) {
      ambiguous.push(token);
      return token;
    }
    if (reading.decimals === null) return reading.digits;
    const point = convention.decimal === "," && latex ? "{,}" : convention.decimal;
    return `${reading.digits}${point}${reading.decimals}`;
  });
  return { text: converted, ambiguous };
}
