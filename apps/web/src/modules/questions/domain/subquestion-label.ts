import { optionLabelAt } from "./question-type";

/**
 * O rótulo de uma subquestão: **projeção da ordem**, como a letra da alternativa (ADR 0012, D9).
 *
 * A subquestão não guarda "a)" nem "II." como identidade. A ordem dos nós diz que ela é a segunda,
 * e o rótulo sai daí, no estilo que o livro usava. O rótulo que o livro imprimiu fica em
 * `originalLabel` do nó, e serve para duas coisas: auditar e **descobrir o estilo** (`a)`, `I.`,
 * `1.`). Quem reordena as filhas não precisa renomear nenhuma.
 */

/** A família do rótulo: o que muda de uma posição para a seguinte. */
export const LABEL_KINDS = [
  "LOWER_LETTER",
  "UPPER_LETTER",
  "LOWER_ROMAN",
  "UPPER_ROMAN",
  "NUMBER",
  /** A proposição do somatório do vestibular: `(01)`, `(02)`, `(04)`, `(08)`… — potência de dois. */
  "POWER_OF_TWO",
] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];

export interface SubquestionLabelStyle {
  readonly kind: LabelKind;
  /** O que vem antes do símbolo: `(` em `(a)`. */
  readonly prefix: string;
  /** O que vem depois: `)` em `a)`, `.` em `II.`. */
  readonly suffix: string;
}

/** `a)` — o padrão quando as filhas não dizem nada (livro sem rótulo, subquestão recém-criada). */
export const DEFAULT_LABEL_STYLE: SubquestionLabelStyle = {
  kind: "LOWER_LETTER",
  prefix: "",
  suffix: ")",
};

const ROMAN_VALUES: readonly (readonly [number, string])[] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

/** `0 → I`, `1 → II`, `3 → IV`. Passa de 3999 só em dado corrompido; aí cai no número. */
function romanAt(index: number): string {
  let rest = index + 1;
  if (rest > 3999) return String(rest);
  let out = "";
  for (const [value, symbol] of ROMAN_VALUES) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

/** A letra da posição: `a…z`, depois `aa, ab…` — a mesma regra da alternativa. */
const letterAt = (index: number): string => optionLabelAt(index);

/**
 * O rótulo da filha de índice `index` (a partir de 0): `a)`, `II.`, `(c)`, `3.`.
 *
 * Sem estilo, o padrão. `index` negativo é erro de quem chama, como em `optionLabelAt`.
 */
export function projectLabel(
  index: number,
  style: SubquestionLabelStyle = DEFAULT_LABEL_STYLE,
): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`Índice de subquestão inválido: ${index}`);
  }

  let symbol: string;
  switch (style.kind) {
    case "LOWER_LETTER":
      symbol = letterAt(index);
      break;
    case "UPPER_LETTER":
      symbol = letterAt(index).toUpperCase();
      break;
    case "LOWER_ROMAN":
      symbol = romanAt(index).toLowerCase();
      break;
    case "UPPER_ROMAN":
      symbol = romanAt(index);
      break;
    case "NUMBER":
      symbol = String(index + 1);
      break;
    case "POWER_OF_TWO":
      // 01, 02, 04, 08, 16, 32, 64: o peso de cada proposição na soma. Passa de 2^30 só em dado
      // corrompido; aí o número deixa de ser exato e o rótulo cai na posição.
      symbol = String(index < 30 ? 2 ** index : index + 1).padStart(2, "0");
      break;
  }
  return `${style.prefix}${symbol}${style.suffix}`;
}

/** Os rótulos de `count` filhas, na ordem. */
export const projectLabels = (
  count: number,
  style: SubquestionLabelStyle = DEFAULT_LABEL_STYLE,
): readonly string[] => Array.from({ length: count }, (_, index) => projectLabel(index, style));

/** `(a)`, `a)`, `a.`, `I -`: o miolo e a pontuação em volta. */
const SPLIT = /^([([]?)\s*([A-Za-z]+|\d+)\s*([)\].:\-–—]*)$/;
const ROMAN_CORE = /^[IVXLCDM]+$/i;

interface ParsedLabel {
  readonly core: string;
  readonly prefix: string;
  readonly suffix: string;
}

function parse(label: string | null | undefined): ParsedLabel | null {
  const match = SPLIT.exec((label ?? "").trim());
  if (match === null) return null;
  return { prefix: match[1] ?? "", core: match[2] ?? "", suffix: match[3] ?? "" };
}

/**
 * O estilo que os rótulos originais das filhas sugerem.
 *
 * Olha o **conjunto**, não um rótulo: `c)` sozinho é letra, mas é também o numeral romano 100, e
 * `I` é a letra maiúscula e o numeral um. O desempate é a sequência — romano quando algum rótulo
 * tem mais de uma letra romana (`ii`, `IV`) ou quando a série começa em `i`/`I` e todos os outros
 * são numerais válidos —, e letra no resto. A pontuação vem do primeiro rótulo legível, e o
 * padrão (`a)`) cobre o que ninguém soube dizer.
 */
export function inferLabelStyle(
  originalLabels: readonly (string | null | undefined)[],
): SubquestionLabelStyle {
  const parsed = originalLabels.flatMap((label) => {
    const one = parse(label);
    return one === null ? [] : [one];
  });
  const first = parsed[0];
  if (first === undefined) return DEFAULT_LABEL_STYLE;

  const { prefix, suffix } = first;
  const cores = parsed.map((entry) => entry.core);

  // `(01) (02) (04) (08)`: o somatório do vestibular (UFBA). Só a série inteira de potências de dois,
  // com o zero à esquerda — "(01) (02)" soltos são uma numeração comum com zero à esquerda.
  if (cores.length >= 3 && cores.every((core, index) => core === String(2 ** index).padStart(2, "0"))) {
    return { kind: "POWER_OF_TWO", prefix, suffix };
  }

  if (cores.every((core) => /^\d+$/.test(core))) return { kind: "NUMBER", prefix, suffix };

  // Mistura de número e letra não é série de nada: fica com o padrão, que ao menos é legível.
  if (!cores.every((core) => /^[A-Za-z]+$/.test(core))) return DEFAULT_LABEL_STYLE;

  const allRoman = cores.every((core) => ROMAN_CORE.test(core));
  const looksRoman =
    allRoman && (cores.some((core) => core.length > 1) || first.core.toLowerCase() === "i");

  const lower = first.core === first.core.toLowerCase();
  if (looksRoman) return { kind: lower ? "LOWER_ROMAN" : "UPPER_ROMAN", prefix, suffix };

  return { kind: lower ? "LOWER_LETTER" : "UPPER_LETTER", prefix, suffix };
}
