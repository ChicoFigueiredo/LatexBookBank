import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { applyQuestionPatch } from "@modules/agents/application/apply-question-patch";
import { diffPatch } from "@modules/agents/domain/patch-diff";
import { parseQuestionPatch, PATCH_SCHEMA_VERSION } from "@modules/agents/domain/question-patch";
import { normalizeQuery } from "@modules/questions/domain/search-query";
import { CAPTURE_REVIEW_TAG } from "@modules/scan/domain/capture-guard";
import { RESOLUTION_REVIEW_TAG } from "@modules/scan/domain/resolution-write";
import { SUBQUESTIONS_REVIEW_TAG } from "@modules/questions/domain/subquestion-marks";

import type { McpServices } from "../infrastructure/mcp-services";
import { formatQuestion, typeLabel } from "./format";
import { scopeOf } from "./consultar";
import { defineTool, McpToolError } from "./tool-kit";

/**
 * O poder 4 (ADR 0015): **as filas de revisão**.
 *
 * Cada fila é uma etiqueta que a varredura (ou a correção de subquestões) pôs numa questão que
 * deixou em dúvida. Revisar é olhar o texto ao lado da **imagem do trecho do livro** e, achando
 * certo (ou corrigido), tirar a etiqueta. A varredura em si não tem ferramenta: o MCP não começa
 * scan.
 */

const QUEUES = {
  resolucao: {
    tag: RESOLUTION_REVIEW_TAG,
    about:
      "A resolução e a resposta foram lidas do livro de resoluções e emparelhadas com o exercício; confira se são desta questão e se o texto bate com a imagem.",
  },
  captura: {
    tag: CAPTURE_REVIEW_TAG,
    about:
      "A captura da questão falhou numa trava (texto cortado, símbolo perdido, item trocado) e ficou o texto do OCR; confira com a imagem e corrija.",
  },
  subquestoes: {
    tag: SUBQUESTIONS_REVIEW_TAG,
    about:
      "A questão foi repartida em subquestões (a, b, c...) e a divisão ficou em dúvida; confira se as partes e as figuras estão certas.",
  },
} as const;

const QUEUE_NAMES = ["resolucao", "captura", "subquestoes"] as const;

const queueField = z
  .enum(QUEUE_NAMES)
  .describe(
    "A fila: 'resolucao' (resolucao-revisar), 'captura' (captura-revisar) ou 'subquestoes' (subquestoes-revisar).",
  );

export function registerReviewTools(server: McpServer, services: McpServices): void {
  defineTool(server, {
    name: "listar_fila_de_revisao",
    title: "Listar uma fila de revisão",
    description:
      "Lista as questões de uma fila de revisão (a etiqueta resolucao-revisar, captura-revisar ou subquestoes-revisar). " +
      "Filtre por biblioteca ou livro para trabalhar um de cada vez. Depois, use ver_questao_para_revisar em cada uma.",
    input: {
      fila: queueField,
      biblioteca_id: z.string().optional().describe("Só esta biblioteca."),
      livro_id: z.string().optional().describe("Só este livro."),
      limite: z.number().int().min(1).max(50).default(20).describe("Quantos itens (padrão 20)."),
      deslocamento: z.number().int().min(0).max(100_000).default(0).describe("Pular os N primeiros."),
    },
    readOnly: true,
    run: async (input) => {
      const queue = QUEUES[input.fila];
      const scope = await scopeOf(services, input);
      const query = normalizeQuery({
        text: "",
        tags: [queue.tag],
        types: [],
        limit: input.limite,
        offset: input.deslocamento,
      });

      const result = await services.search.search({ ...query, scope });
      if (result.hits.length === 0) {
        return { text: `A fila "${queue.tag}" está vazia${input.livro_id ? " neste livro" : ""}.` };
      }

      const lines = result.hits.map(
        (hit) =>
          `- ${hit.id} · ${typeLabel(hit.type)} · ${hit.where ?? "(sem livro)"}\n  ${hit.excerpt}`,
      );
      const more = result.hasMore
        ? `\n\nHá mais: repita com deslocamento=${input.deslocamento + input.limite}.`
        : "";
      return {
        text:
          `Fila ${queue.tag} — ${queue.about}\n\n${result.hits.length} item(ns) nesta página:\n` +
          `${lines.join("\n")}${more}`,
      };
    },
  });

  defineTool(server, {
    name: "ver_questao_para_revisar",
    title: "Ver uma questão com a imagem do livro",
    description:
      "Mostra a questão completa e, junto, a IMAGEM do trecho do livro de onde ela veio (recorte guardado, ou a página do PDF), para conferir o texto contra o original. " +
      "Se for uma resolução, a imagem pode ser de outro livro (o de resoluções). Para corrigir, use editar_questao; para dar por revisada, marcar_como_revisada.",
    input: { questao_id: z.string().min(1).describe("Id da questão.") },
    readOnly: true,
    run: async ({ questao_id }) => {
      const question = await services.questionReader.find(questao_id);
      if (question === null) throw new McpToolError("Não encontrei esta questão.");

      const source = await services.sourceImages(questao_id);

      const origin =
        source.anchors.length === 0
          ? "Esta questão não tem trecho do livro registrado (não veio de uma varredura)."
          : source.images
              .map(
                (image, index) =>
                  `Imagem ${index + 1}: ${image.anchor.role === "PRIMARY" ? "enunciado" : image.anchor.role.toLowerCase()}` +
                  `, ${image.anchor.sourcePublicationTitle ?? "livro"}, página ${image.anchor.pageNumber} (${image.origin})`,
              )
              .join("\n");
      const problems =
        source.problems.length > 0 ? `\nSem imagem: ${source.problems.join(" · ")}` : "";
      const omitted =
        source.anchors.length > source.images.length + source.problems.length
          ? `\n(Há mais ${source.anchors.length - source.images.length - source.problems.length} trecho(s) não mostrados.)`
          : "";

      return {
        text: `${formatQuestion(question)}\n\n## Origem\n${origin}${problems}${omitted}`,
        images: source.images.map((image) => ({ data: image.data, mimeType: image.mimeType })),
      };
    },
  });

  defineTool(server, {
    name: "marcar_como_revisada",
    title: "Dar a questão por revisada",
    description:
      "Tira a etiqueta da fila de revisão (resolucao-revisar, captura-revisar ou subquestoes-revisar) da questão: ela sai da fila. " +
      "Use depois de conferir com a imagem do livro (e de corrigir com editar_questao, se preciso). " +
      "Fica no histórico de revisões da questão.",
    input: {
      questao_id: z.string().min(1).describe("Id da questão."),
      fila: queueField,
    },
    idempotent: true,
    run: async ({ questao_id, fila }) => {
      const queue = QUEUES[fila];
      const state = await services.readState(questao_id);
      if (state === null) throw new McpToolError("Não encontrei esta questão.");
      if (!state.tags.includes(queue.tag)) {
        return { text: `A questão já não está na fila ${queue.tag}.` };
      }

      const patch = parseQuestionPatch({
        schemaVersion: PATCH_SCHEMA_VERSION,
        summary: `Revisada (${queue.tag}) pela IA, via servidor MCP`,
        tags: { names: state.tags.filter((name) => name !== queue.tag) },
      });
      const changes = diffPatch(state, patch);

      const result = await applyQuestionPatch(
        services.patches,
        {
          questionId: questao_id,
          patch,
          approvedChangeIds: changes.map((change) => change.id),
          origin: "AGENT",
        },
        services.validation,
      );
      return {
        text: `Questão dada por revisada: saiu da fila ${queue.tag} (revisão nº ${result.revisionNumber} no histórico).`,
      };
    },
  });
}
