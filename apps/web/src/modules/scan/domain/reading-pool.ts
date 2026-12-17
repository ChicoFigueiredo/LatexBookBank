/**
 * O número impresso na primeira linha de uma leitura (Hill, Griffiths e Lim; Maddala): quem lê o recorte escreve ali o número que
 * está na margem, e a religação confere que é o do exercício antes de aceitar a leitura.
 */

export interface PrintedLead {
  /** "5.8", "C.4" ou "?" (a visão não leu o número). */
  readonly number: string;
  readonly star: boolean;
  /** O que sobra depois do número. */
  readonly body: string;
}

const LEAD = /^\s*\$?\s*((?:[A-C]|\d{1,2})\s*\.\s*\d{1,2}|\?)\s*(\*?)\s*(?:\$\s*\\blacklozenge\s*\$)?\s*\$?\s*(?:\n|$|(?=[A-Z(]))/;

/** O número simples do Maddala ("5.", "12.*"): o exercício recomeça em 1 a cada capítulo. */
const PLAIN_LEAD = /^\s*(\*?)\s*\$?\s*(\d{1,2})\s*\.\s*(\*?)\s*\$?\s*(?:\n|\s(?=\S)|$)/;

export function printedLead(reading: string): PrintedLead | null {
  const lead = LEAD.exec(reading);
  if (lead !== null) return { number: lead[1]!.replace(/\s+/g, ""), star: lead[2] === "*", body: reading.slice(lead[0].length).trim() };
  const plain = PLAIN_LEAD.exec(reading);
  if (plain === null) return null;
  return { number: plain[2]!, star: plain[1] === "*" || plain[3] === "*", body: reading.slice(plain[0].length).trim() };
}

/** Tira o "?" que a leitura de um recorte de continuação (sem número impresso) traz na primeira linha; o resto fica como está. */
export function stripUnreadNumber(reading: string): string {
  const lead = printedLead(reading);
  return lead !== null && lead.number === "?" ? lead.body : reading;
}

/**
 * O número `capítulo-problema` da primeira linha de uma leitura do Hadley ("7-55.", "*5-10."): o OCR e a mão escrevem o hífen de vários jeitos, e
 * o número volta com hífen simples ("7-55"). `?` é o recorte de continuação, sem número impresso.
 */
const DASH_LEAD = /^\s*\$?\s*(\*?)\s*(\d{1,2}\s*[-–—~]{1,2}\s*\d{1,3}|\?)\s*[.,]?\s*(\*?)\s*\$?\s*(?:\n|\s|$)/;

export function printedDashLead(reading: string): PrintedLead | null {
  const lead = DASH_LEAD.exec(reading);
  if (lead === null) return null;
  return { number: lead[2]!.replace(/\s+/g, "").replace(/[–—~]+/g, "-"), star: lead[1] === "*" || lead[3] === "*", body: reading.slice(lead[0].length).trim() };
}
