/**
 * O formato de saída das IAs na nuvem (Anthropic e OpenRouter): o formato 2.3 do Math Derive em JSON
 * Schema, num objeto `{itens: [...]}` (a saída estruturada não aceita um array na raiz).
 */

/**
 * A versão do schema entra na chave do cache em disco: mudou o schema, as respostas antigas não valem.
 * 2: um objeto por papel, com os campos obrigatórios (na versão 1 tudo menos `papel` era opcional e o
 * GLM devolvia a célula de cálculo só com `unicode`, sem `esperado`: o veredito virava `sem_gabarito`).
 */
export const SCHEMA_VERSION = 2;

const text = { type: "string" } as const;

const EXPECTED_SCHEMA = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        tipo: { type: "string", enum: ["verdade", "valor", "expressao", "nao_proposicao"] },
        valor: text,
        latex: text,
      },
      required: ["tipo"],
      additionalProperties: false,
    },
  ],
} as const;

/**
 * O formato 2.3 em JSON Schema estrito, um objeto por papel (`anyOf`). Toda a saída estruturada exige
 * `additionalProperties: false`, então as camadas livres do gráfico (`camadas`, `pontos`, `janela`) não
 * cabem: o motor não as lê na Conferência (a figura só é conferida por quem revisa). Na célula de
 * cálculo `latex`, `unicode`, `esperado` (pode ser `null`) e `origem` são obrigatórios: o modelo não
 * pode omitir o esperado sem dizer que não há.
 */
const CELL_SCHEMA = {
  anyOf: [
    {
      type: "object",
      properties: { papel: { type: "string", enum: ["texto"] }, markdown: text, suspeita: text },
      required: ["papel", "markdown"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        papel: { type: "string", enum: ["calculo"] },
        latex: text,
        unicode: text,
        esperado: EXPECTED_SCHEMA,
        origem: text,
        suspeita: text,
      },
      required: ["papel", "latex", "unicode", "esperado", "origem"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { papel: { type: "string", enum: ["grafico"] }, suspeita: text },
      required: ["papel"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        papel: { type: "string", enum: ["venn"] },
        conjuntos: { type: "array", items: text },
        sombrear: text,
        suspeita: text,
      },
      required: ["papel", "conjuntos"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { papel: { type: "string", enum: ["flechas"] }, de: text, para: text, relacao: text, suspeita: text },
      required: ["papel"],
      additionalProperties: false,
    },
  ],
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
