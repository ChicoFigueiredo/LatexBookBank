/**
 * Leituras da visão guardadas por **número impresso** (Hill, Griffiths e Lim). A visão (ou quem a substitui) escreve na primeira
 * linha o número que está na margem do recorte; a chave do exercício vem da sequência da captura. Quando a captura corrige a
 * sequência (um exercício que a tinta perdia agora é achado), as leituras antigas deixam de casar com a chave pelo recorte, mas
 * continuam certas pelo número que trazem: este módulo as liga de volta, desde que o enunciado da camada confirme.
 */

export interface PrintedLead {
  /** "5.8", "C.4" ou "?" (a visão não leu o número). */
  readonly number: string;
  readonly star: boolean;
  /** O que sobra depois do número. */
  readonly body: string;
}

const LEAD = /^\s*\$?\s*((?:[A-C]|\d{1,2})\s*\.\s*\d{1,2}|\?)\s*(\*?)\s*\$?\s*(?:\n|$|(?=[A-Z(]))/;

export function printedLead(reading: string): PrintedLead | null {
  const lead = LEAD.exec(reading);
  if (lead === null) return null;
  return { number: lead[1]!.replace(/\s+/g, ""), star: lead[2] === "*", body: reading.slice(lead[0].length).trim() };
}

const NEXT_NUMBER = /^\s*\$?\s*((?:[A-C]|\d{1,2})\.\d{1,2})\s*\*?\s*\$?\s+\S/;

/** O recorte que trouxe o exercício vizinho junto: a leitura termina onde começa, no começo da linha, outro número impresso do mesmo capítulo. */
export function trimToOwn(body: string, number: string): string {
  const [chapter = ""] = number.split(".");
  const lines = body.split("\n");
  for (let at = 1; at < lines.length; at++) {
    const next = NEXT_NUMBER.exec(lines[at]!);
    if (next === null) continue;
    const [otherChapter = "", other = "0"] = next[1]!.split(".");
    if (otherChapter === chapter && Number.parseInt(other, 10) > Number.parseInt(number.split(".")[1] ?? "0", 10) && lines[at - 1]!.trim().length <= 160 && /[.?:)$]\s*$/.test(lines[at - 1]!)) return lines.slice(0, at).join("\n").trim();
  }
  return body;
}

const wordsOf = (text: string, minimum: number): Set<string> =>
  new Set(
    text
      .replace(/\$[^$]*\$/g, " ")
      .toLowerCase()
      .match(/[a-z]+/g)
      ?.filter((word) => word.length >= minimum) ?? [],
  );

/** Quanto de `part` está em `whole`, de 0 a 1. */
const share = (part: Set<string>, whole: Set<string>): number => {
  if (part.size === 0) return 0;
  let found = 0;
  for (const word of part) if (whole.has(word)) found++;
  return found / part.size;
};

/**
 * A leitura é do exercício que a camada de texto mostra: as palavras do enunciado (que o OCR lê bem) estão na leitura, e as da
 * leitura, na camada. A matemática, que o OCR lê mal, não entra na conta (fora do `$ $` e só com 5 letras ou mais).
 */
export function fitsText(reading: string, layer: string): boolean {
  const fromLayer = wordsOf(layer, 5);
  const fromReading = wordsOf(reading, 5);
  if (fromLayer.size < 3 || fromReading.size < 3) return false;
  return share(fromLayer, fromReading) >= 0.5 && share(fromReading, fromLayer) >= 0.5;
}
