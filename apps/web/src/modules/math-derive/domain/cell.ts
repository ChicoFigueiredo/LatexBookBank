/**
 * A Célula (formato 2.3 da proposta do Math Derive): um passo que o motor lê, montado pela IA a partir
 * de um item. Aqui só o que o app precisa saber dela: o papel, a fórmula nas duas escritas e o
 * `esperado`, que é a resposta do livro na forma que o motor compara.
 */

export type Expected =
  | { readonly tipo: "verdade"; readonly valor: "V" | "F" }
  | { readonly tipo: "nao_proposicao" }
  | { readonly tipo: "valor" | "expressao"; readonly valor: string; readonly latex?: string };

export interface TextCell {
  readonly papel: "texto";
  readonly markdown: string;
}

export interface CalcCell {
  readonly papel: "calculo";
  readonly latex: string;
  readonly unicode: string;
  readonly esperado: Expected | null;
  readonly origem: string;
  readonly suspeita?: string;
}

/** Gráfico, Venn e flechas: o motor desenha, quem revisa confere a figura. Sem gabarito automático. */
export interface FigureCell {
  readonly papel: "grafico" | "venn" | "flechas";
  readonly [campo: string]: unknown;
}

export type MathCell = TextCell | CalcCell | FigureCell;

export const FIGURE_ROLES = ["grafico", "venn", "flechas"] as const;

export const isCalc = (cell: MathCell): cell is CalcCell => cell.papel === "calculo";
export const isFigure = (cell: MathCell): cell is FigureCell =>
  (FIGURE_ROLES as readonly string[]).includes(cell.papel);

export interface ItemCells {
  readonly id: string;
  readonly celulas: readonly MathCell[];
}

export interface ParsedCells {
  readonly items: readonly ItemCells[];
  /** O que não deu para ler: a resposta inteira inválida, ou uma célula descartada. */
  readonly problems: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

function parseExpected(raw: unknown): Expected | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return undefined;
  const tipo = raw["tipo"];
  if (tipo === "nao_proposicao") return { tipo };
  if (tipo === "verdade") {
    const valor = str(raw["valor"])?.trim().toUpperCase();
    return valor === "V" || valor === "F" ? { tipo, valor } : undefined;
  }
  if (tipo === "valor" || tipo === "expressao") {
    const valor = str(raw["valor"]);
    if (valor === null || valor.trim() === "") return null;
    const latex = str(raw["latex"]);
    return { tipo, valor: valor.trim(), ...(latex !== null && latex.trim() ? { latex: latex.trim() } : {}) };
  }
  return undefined;
}

function parseCell(raw: unknown): MathCell | string {
  if (!isRecord(raw)) return "célula que não é objeto";
  const papel = raw["papel"];
  if (papel === "texto") {
    const markdown = str(raw["markdown"]);
    return markdown === null ? "célula de texto sem markdown" : { papel, markdown };
  }
  if (papel === "calculo") {
    const unicode = str(raw["unicode"])?.trim();
    const latex = str(raw["latex"])?.trim();
    // A paridade pede as duas escritas; a que faltar copia a outra, e a divergência aparece como
    // Saída diferente em vez de a célula sumir.
    if (!unicode && !latex) return "célula de cálculo sem fórmula";
    const esperado = parseExpected(raw["esperado"]);
    if (esperado === undefined) return `esperado inválido: ${JSON.stringify(raw["esperado"])}`;
    const suspeita = str(raw["suspeita"]);
    return {
      papel,
      unicode: unicode ?? (latex as string),
      latex: latex ?? (unicode as string),
      esperado,
      origem: str(raw["origem"]) ?? "",
      ...(suspeita !== null && suspeita.trim() ? { suspeita: suspeita.trim() } : {}),
    };
  }
  if (papel === "grafico" || papel === "venn" || papel === "flechas") {
    return { ...raw, papel } as FigureCell;
  }
  return `papel desconhecido: ${String(papel)}`;
}

/** Lê o que a IA devolveu para `expectedIds`; o que faltar ou sobrar vira problema, não exceção. */
export function parseItemCells(text: string, expectedIds: readonly string[]): ParsedCells {
  const problems: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(stripFences(text));
  } catch {
    return { items: [], problems: ["a resposta não é JSON"] };
  }
  const list = Array.isArray(json) ? json : isRecord(json) && Array.isArray(json["itens"]) ? json["itens"] : null;
  if (list === null) return { items: [], problems: ["a resposta não é um array de itens"] };

  const items: ItemCells[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry["id"] !== "string" || !Array.isArray(entry["celulas"])) {
      problems.push("item sem id ou sem celulas");
      continue;
    }
    const id = entry["id"];
    if (!expectedIds.includes(id)) {
      problems.push(`${id}: item que ninguém pediu`);
      continue;
    }
    const celulas: MathCell[] = [];
    for (const raw of entry["celulas"]) {
      const cell = parseCell(raw);
      if (typeof cell === "string") problems.push(`${id}: ${cell}`);
      else celulas.push(cell);
    }
    items.push({ id, celulas });
  }
  for (const id of expectedIds) {
    if (!items.some((item) => item.id === id)) problems.push(`${id}: a IA não devolveu o item`);
  }
  return { items, problems };
}

/** Tira a cerca ```json que o modelo põe mesmo quando se pede só o array. */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced ? (fenced[1] as string) : trimmed;
}
