import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { TranscriptionTopic } from "../domain/acervo";
import { parseItemCells } from "../domain/cell";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import type { CellTranscriber, TranscribeOutcome } from "../application/ports";
import { topicAddendum, topicKeyPart } from "./topic-addendum";
import { readCache } from "./transcription-cache";

/**
 * A IA que monta as células: o Ollama local, com as instruções de transcrição do Math Derive
 * (`livros/instrucoes-transcricao.md`) como mensagem de sistema e os itens (formato 2.2) como
 * mensagem do usuário.
 *
 * Fala a API **nativa** do Ollama (`/api/chat`), e não a compatível com a OpenAI, por uma razão: só
 * a nativa deixa pedir o `num_ctx`. As instruções têm ~18 KB (uns 6 mil tokens); com o contexto
 * padrão do Ollama (4096) elas seriam cortadas em silêncio e o modelo transcreveria sem as regras.
 * A saída é restringida por um JSON Schema, para o modelo não devolver texto em volta.
 *
 * As respostas ficam em cache em disco, por modelo + instruções + itens: refazer a conferência não
 * chama a IA de novo.
 */

export interface OllamaTranscriberOptions {
  /** O endereço do Ollama, com ou sem o `/v1` da API compatível. */
  readonly baseUrl: string;
  readonly model: string;
  /** O texto de `instrucoes-transcricao.md`. */
  readonly instructions: string;
  /** Pasta do cache de respostas; `null` desliga o cache. */
  readonly cacheDir: string | null;
  readonly numCtx?: number;
  readonly numPredict?: number;
  /** `schema` (padrão) restringe a saída ao formato 2.3; `json` só pede JSON válido. */
  readonly format?: "schema" | "json";
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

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
        },
      ],
    },
    origem: { type: "string" },
    suspeita: { type: "string" },
    camadas: { type: "array", items: { type: "object" } },
    pontos: { type: "array", items: { type: "array", items: { type: "string" } } },
    janela: { type: ["object", "null"] },
    conjuntos: { type: "array", items: { type: "string" } },
    sombrear: { type: ["string", "null"] },
    de: { type: "string" },
    para: { type: "string" },
    relacao: { type: "string" },
  },
  required: ["papel"],
} as const;

const OUTPUT_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: { id: { type: "string" }, celulas: { type: "array", items: CELL_SCHEMA } },
    required: ["id", "celulas"],
  },
} as const;

/** O que o app acrescenta às instruções do Math Derive: a conversão de números não é da IA. */
export function conventionAddendum(convention: NumericConvention, shape: "array" | "itens" = "array"): string {
  const decimal = convention.decimal === "," ? "vírgula" : "ponto";
  const thousands =
    convention.thousands === "" ? "nenhum separador" : convention.thousands === "." ? "ponto" : convention.thousands === "," ? "vírgula" : "espaço";
  return [
    "",
    "## Adendo do LatexBookBank (vale sobre a seção 4, Números)",
    "",
    "**Não converta números.** Copie cada número exatamente como o item o imprime, no `latex`, no `unicode` e no",
    "`esperado`: o aplicativo traduz os separadores por código, antes de mandar ao motor. Ignore a instrução",
    "de trocar ponto por vírgula ou de tirar o separador de milhar.",
    `Neste livro o decimal é ${decimal} e o separador de milhar é ${thousands}.`,
    "",
    shape === "array"
      ? "Devolva só o array JSON, na ordem dos itens recebidos, um objeto por item, com o mesmo `id`."
      : "Devolva o objeto JSON `{\"itens\": [...]}`, com um objeto por item recebido, na ordem deles, com o mesmo `id`.",
  ].join("\n");
}

export class OllamaCellTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;
  private readonly native: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: OllamaTranscriberOptions) {
    this.model = options.model;
    this.instructionsDigest = createHash("sha256").update(options.instructions).digest("hex").slice(0, 12);
    this.native = options.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
    this.doFetch = options.fetch ?? fetch;
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    const ids = items.map((item) => item.id);
    const userMessage = JSON.stringify(items.map(({ hash: _hash, ...rest }) => rest));
    const system = this.options.instructions + conventionAddendum(convention) + topicAddendum(topics);
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          this.model,
          this.instructionsDigest,
          this.options.numCtx ?? DEFAULT_NUM_CTX,
          this.options.format ?? "schema",
          convention,
          userMessage,
          ...topicKeyPart(topics),
        ]),
      )
      .digest("hex");

    const cachePath = this.options.cacheDir === null ? null : join(this.options.cacheDir, `${key}.json`);
    if (cachePath !== null) {
      const hit = await readCache(cachePath);
      if (hit !== null) {
        return { parsed: parseItemCells(hit.response, ids), cached: true, elapsedMs: hit.elapsedMs };
      }
    }

    const started = Date.now();
    const response = await this.chat(system, userMessage);
    const elapsedMs = Date.now() - started;

    const parsed = parseItemCells(response, ids);
    // Resposta sem item nenhum aproveitável (JSON truncado, texto solto) não vira cache: refazer
    // tem de chamar a IA de novo, e não repetir o erro.
    if (cachePath !== null && parsed.items.length > 0) {
      await mkdir(this.options.cacheDir as string, { recursive: true });
      await writeFile(
        cachePath,
        JSON.stringify({ model: this.model, ids, convention, elapsedMs, response, createdAt: new Date().toISOString() }),
        "utf8",
      );
    }
    return { parsed, cached: false, elapsedMs };
  }

  private async chat(system: string, user: string): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.model,
      stream: false,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      format: (this.options.format ?? "schema") === "schema" ? OUTPUT_SCHEMA : "json",
      options: {
        num_ctx: this.options.numCtx ?? DEFAULT_NUM_CTX,
        num_predict: this.options.numPredict ?? 6144,
        temperature: 0,
      },
    };
    // Só os modelos que raciocinam aceitam (e precisam de) `think`; nos outros o Ollama responde 400.
    if (/qwen3|deepseek-r1|gpt-oss/i.test(this.model)) body["think"] = false;

    const response = await this.doFetch(`${this.native}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 15 * 60_000),
    });
    if (!response.ok) {
      throw new Error(`Ollama respondeu ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const json = (await response.json()) as { message?: { content?: string } };
    return json.message?.content ?? "";
  }
}

const DEFAULT_NUM_CTX = 16_384;

/** O texto das instruções de transcrição, na pasta do Math Derive. */
export async function loadInstructions(mathDeriveDir: string): Promise<string> {
  return readFile(join(mathDeriveDir, "livros", "instrucoes-transcricao.md"), "utf8");
}
