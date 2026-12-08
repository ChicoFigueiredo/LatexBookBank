/**
 * O formato de saída das IAs na nuvem (Anthropic e OpenRouter): o formato 2.3 do Math Derive em JSON
 * Schema, num objeto `{itens: [...]}` (a saída estruturada não aceita um array na raiz).
 */

/**
 * O formato 2.3 em JSON Schema estrito. Toda a saída estruturada exige `additionalProperties: false`,
 * então as camadas livres do gráfico (`camadas`, `pontos`, `janela`) não cabem: o motor não as lê na
 * Conferência (a figura só é conferida por quem revisa), e Venn e flechas têm os campos próprios.
 */
const CELL_SCHEMA = {
  type: "object",
  properties: {
    papel: { type: "string", enum: ["texto", "calculo", "grafico", "venn", "flechas"] },
    markdown: { type: "string" },
    latex: { type: "string" },
    unicode: { type: "string" },
    esperado: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            tipo: { type: "string", enum: ["verdade", "valor", "expressao", "nao_proposicao"] },
            valor: { type: "string" },
            latex: { type: "string" },
          },
          required: ["tipo"],
          additionalProperties: false,
        },
      ],
    },
    origem: { type: "string" },
    suspeita: { type: "string" },
    conjuntos: { type: "array", items: { type: "string" } },
    sombrear: { type: "string" },
    de: { type: "string" },
    para: { type: "string" },
    relacao: { type: "string" },
  },
  required: ["papel"],
  additionalProperties: false,
} as const;

export const OUTPUT_FORMAT = {
  type: "json_schema",
  schema: {
    type: "object",
    properties: {
      itens: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, celulas: { type: "array", items: CELL_SCHEMA } },
          required: ["id", "celulas"],
          additionalProperties: false,
        },
      },
    },
    required: ["itens"],
    additionalProperties: false,
  },
} as const;

/** Do texto da resposta ao array de itens que `parseItemCells` lê; o que não é JSON volta como veio. */
export function unwrapItems(text: string): string {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(trimmed) as { itens?: unknown };
    if (Array.isArray(parsed.itens)) return JSON.stringify(parsed.itens);
  } catch {
    // não é JSON: o parseItemCells reporta
  }
  return text;
}
