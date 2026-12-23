/** As unidades que as regras numéricas conhecem: onde começam no fim de um texto, dimensão e fator SI. */

type Dimension = readonly [
  mass: number,
  length: number,
  time: number,
  current: number,
  temperature: number,
];

const dim = (mass = 0, length = 0, time = 0, current = 0, temperature = 0): Dimension => [
  mass,
  length,
  time,
  current,
  temperature,
];

const BASE: Readonly<Record<string, number>> = {
  m: 1,
  g: 1e-3,
  s: 1,
  N: 1,
  J: 1,
  W: 1,
  V: 1,
  A: 1,
  C: 1,
  F: 1,
  H: 1,
  T: 1,
  Hz: 1,
  Pa: 1,
  K: 1,
  mol: 1,
  Ω: 1,
  eV: 1.602176634e-19,
  L: 1e-3,
  l: 1e-3,
  Wb: 1,
  rad: 1,
  cal: 4.186,
  cd: 1,
  dB: 1,
  S: 1,
};
const PREFIXES: Readonly<Record<string, number>> = {
  "": 1,
  p: 1e-12,
  n: 1e-9,
  µ: 1e-6,
  m: 1e-3,
  c: 1e-2,
  d: 1e-1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  h: 1e2,
};
const FACTORS: ReadonlyMap<string, number> = new Map<string, number>([
  ...Object.entries(PREFIXES).flatMap(([prefix, scale]) =>
    Object.entries(BASE).map(([base, value]): [string, number] => [prefix + base, scale * value]),
  ),
  ...Object.entries({
    kg: 1,
    min: 60,
    h: 3600,
    atm: 101325,
    "°": Math.PI / 180,
    "%": 0.01,
    "°C": 1,
    u: 1.6605390666e-27,
    ano: 3.156e7,
    anos: 3.156e7,
    dia: 86400,
    dias: 86400,
    newtons: 1,
    newton: 1,
    metros: 1,
    metro: 1,
    segundos: 1,
    segundo: 1,
    joules: 1,
    joule: 1,
    watts: 1,
    volts: 1,
    graus: Math.PI / 180,
    rpm: (2 * Math.PI) / 60,
    rev: 2 * Math.PI,
    ohms: 1,
    coulombs: 1,
    amperes: 1,
    kelvin: 1,
    horas: 3600,
    hora: 3600,
    quilômetros: 1000,
    centímetros: 0.01,
    Btu: 1055.06,
    hp: 745.7,
    torr: 133.322,
    mmHg: 133.322,
    bar: 1e5,
    gauss: 1e-4,
    G: 1e-4,
    ly: 9.461e15,
    AU: 1.496e11,
    slug: 14.5939,
    ft: 0.3048,
    in: 0.0254,
    mi: 1609.34,
    lb: 4.448,
  }),
]);

const DIMENSIONS: Readonly<Record<string, Dimension>> = {
  m: dim(0, 1),
  g: dim(1),
  s: dim(0, 0, 1),
  A: dim(0, 0, 0, 1),
  K: dim(0, 0, 0, 0, 1),
  N: dim(1, 1, -2),
  J: dim(1, 2, -2),
  W: dim(1, 2, -3),
  V: dim(1, 2, -3, -1),
  C: dim(0, 0, 1, 1),
  F: dim(-1, -2, 4, 2),
  H: dim(1, 2, -2, -2),
  Ω: dim(1, 2, -3, -2),
  T: dim(1, 0, -2, -1),
  Hz: dim(0, 0, -1),
  Pa: dim(1, -1, -2),
  eV: dim(1, 2, -2),
  L: dim(0, 3),
  l: dim(0, 3),
  cal: dim(1, 2, -2),
  rad: dim(),
};
const TIMES = ["min", "h", "ano", "anos", "dia", "dias", "hora", "horas"];
const PURE = ["°", "graus", "%", "rev", "dB"];

const UNIT_START = /[°%A-Za-zÀ-ÿµΩ]/;
const LETTER = /\p{L}/u;

/** Os termos de um texto de unidade: nome e expoente, o `/` invertendo o sinal dali em diante. */
function terms(unit: string): { readonly name: string; readonly power: number }[] {
  const out: { name: string; power: number }[] = [];
  let sign = 1;
  for (const term of unit.split(/(\/)|[*\s()]+/)) {
    if (!term) continue;
    if (term === "/") {
      sign = -1;
      continue;
    }
    const match = /^(.+?)(?:\^\(?(-?\d+)\)?)?$/.exec(term);
    out.push({ name: match?.[1] ?? term, power: sign * Number(match?.[2] ?? 1) });
  }
  return out;
}

export interface Measure {
  readonly head: string;
  /** A unidade do fim do texto; vazia quando não há. */
  readonly unit: string;
}

/** Separa a expressão da unidade, se o fim do texto for uma unidade conhecida. */
export function splitUnit(text: string): Measure {
  for (let start = 0; start < text.length; start += 1) {
    if (!UNIT_START.test(text[start] as string)) continue;
    if (start > 0 && LETTER.test(text[start - 1] as string)) continue;
    const head = text.slice(0, start).trimEnd().replace(/\*+$/, "").trimEnd();
    if (!head || "+-/^(=".includes(head.at(-1) as string)) continue;
    const unit = text.slice(start).trim().replace(/\.+$/, "");
    if (terms(unit).every((term) => FACTORS.has(term.name))) return { head, unit };
  }
  return { head: text, unit: "" };
}

/** Dimensão e fator SI; `null` se alguma parte não tiver dimensão conhecida. */
export function dimensionOf(
  unit: string,
): { readonly dimension: string; readonly factor: number } | null {
  const sum = [0, 0, 0, 0, 0];
  let factor = 1;
  for (const { name, power } of terms(unit.trim().replace(/\.+$/, ""))) {
    const scale = FACTORS.get(name);
    if (scale === undefined) return null;
    let base: Dimension | undefined;
    if (name === "kg") base = dim(1);
    else if (TIMES.includes(name)) base = dim(0, 0, 1);
    else if (PURE.includes(name)) base = dim();
    else {
      const prefix = Object.keys(PREFIXES).find(
        (p) => name.startsWith(p) && Object.hasOwn(DIMENSIONS, name.slice(p.length)),
      );
      if (prefix !== undefined) base = DIMENSIONS[name.slice(prefix.length)];
    }
    if (base === undefined) return null;
    base.forEach((exponent, i) => {
      sum[i] = (sum[i] as number) + power * exponent;
    });
    factor *= scale ** power;
  }
  return { dimension: sum.join(","), factor };
}
