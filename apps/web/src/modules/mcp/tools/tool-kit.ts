import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";

import {
  AgentRunOutOfScopeError,
  OptionFromAnotherQuestionError,
  QuestionGoneError,
} from "@modules/agents/application/apply-question-patch";
import { NothingApprovedError } from "@modules/agents/domain/apply-patch";
import { PatchRejectedError } from "@modules/agents/domain/question-patch";
import {
  AssessmentNotFoundError,
  ItemNotFoundError,
} from "@modules/assessments/application/manage-assessments";
import { NodeNotFoundError } from "@modules/document-tree/domain/tree-mutations";
import { QuestionNotFoundError as OptionQuestionNotFoundError } from "@modules/questions/application/mutate-options";
import { QuestionNotFoundError } from "@modules/questions/application/save-question";
import {
  InvalidOptionEditError,
  OptionNotFoundError,
} from "@modules/questions/domain/option-mutations";
import { RendererNotConfiguredError } from "@modules/rendering/domain/renderer-not-configured";
import { ConcurrencyConflictError, RendererUnavailableError } from "@/shared/ports";

/**
 * As peças comuns das ferramentas MCP (ADR 0015): o resultado, a tradução de erros e a formatação.
 *
 * A saída é **texto** rotulado, como a das ferramentas do agente interno: o modelo lê prosa melhor
 * que JSON, e a imagem do trecho do livro vai como conteúdo `image` ao lado do texto.
 */

/** Erro de regra da camada MCP: a mensagem já está em português e vai direto para a IA. */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

export interface ToolImage {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface ToolOutput {
  readonly text: string;
  readonly images?: readonly ToolImage[];
}

/** O teto do texto de uma resposta: o cliente de IA corta o que passa disto, e sem aviso. */
const MAX_TEXT = 40_000;

export function clip(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  return `${text.slice(0, MAX_TEXT)}\n\n[…resposta cortada em ${MAX_TEXT} caracteres: peça menos itens ou filtre mais]`;
}

/** Os erros do domínio que a IA pode ler e agir sobre: a mensagem deles já diz o que fazer. */
const READABLE_ERRORS: readonly (abstract new (...args: never[]) => Error)[] = [
  McpToolError,
  PatchRejectedError,
  NothingApprovedError,
  QuestionGoneError,
  AgentRunOutOfScopeError,
  OptionFromAnotherQuestionError,
  QuestionNotFoundError,
  OptionQuestionNotFoundError,
  AssessmentNotFoundError,
  ItemNotFoundError,
  NodeNotFoundError,
  OptionNotFoundError,
  InvalidOptionEditError,
  RendererNotConfiguredError,
  RendererUnavailableError,
];

const GENERIC_ERROR = "Algo não saiu como esperado. Tente de novo em instantes.";

export function errorMessage(error: unknown): string | null {
  if (error instanceof ConcurrencyConflictError) {
    return "A questão mudou enquanto você a editava (outra edição foi gravada antes). Leia-a de novo com ver_questao e refaça a alteração.";
  }
  return READABLE_ERRORS.some((type) => error instanceof type) ? (error as Error).message : null;
}

export async function runTool(name: string, fn: () => Promise<ToolOutput>): Promise<CallToolResult> {
  try {
    const out = await fn();
    return {
      content: [
        { type: "text", text: clip(out.text) },
        ...(out.images ?? []).map((image) => ({
          type: "image" as const,
          data: Buffer.from(image.data).toString("base64"),
          mimeType: image.mimeType,
        })),
      ],
    };
  } catch (error) {
    const known = errorMessage(error);
    // Só o nome do erro vai para o log: a mensagem pode trazer enunciado, caminho ou texto do dono.
    if (known === null) console.error("mcp tool", name, error instanceof Error ? error.name : "erro");
    return { isError: true, content: [{ type: "text", text: known ?? GENERIC_ERROR }] };
  }
}

export interface ToolDef<S extends z.ZodRawShape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: S;
  /** Só lê. */
  readonly readOnly?: boolean;
  /** Apaga ou sobrescreve (a lixeira conta: a questão some das telas). */
  readonly destructive?: boolean;
  /** Repetir a chamada não muda nada além da primeira vez. */
  readonly idempotent?: boolean;
  readonly run: (args: z.infer<z.ZodObject<S>>) => Promise<ToolOutput>;
}

export function defineTool<S extends z.ZodRawShape>(server: McpServer, def: ToolDef<S>): void {
  const readOnly = def.readOnly ?? false;
  server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: def.input,
      annotations: {
        title: def.title,
        readOnlyHint: readOnly,
        destructiveHint: readOnly ? false : (def.destructive ?? false),
        ...(readOnly ? {} : { idempotentHint: def.idempotent ?? false }),
        openWorldHint: false,
      },
    },
    // O SDK já validou os argumentos com o esquema Zod acima.
    ((args: unknown) =>
      runTool(def.name, () => def.run(args as z.infer<z.ZodObject<S>>))) as never,
  );
}

/** Texto de LaTeX em bloco, para o modelo não confundir a fórmula com a prosa em volta. */
export const fenced = (latex: string): string =>
  latex.trim() === "" ? "(vazio)" : `\`\`\`latex\n${latex}\n\`\`\``;

/** A letra da alternativa pela posição: nunca é identidade, só projeção da ordem (D9). */
export { optionLabelAt } from "@modules/questions/domain/question-type";
