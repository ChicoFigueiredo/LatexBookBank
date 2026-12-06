import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { applyQuestionPatch } from "@modules/agents/application/apply-question-patch";
import { diffPatch } from "@modules/agents/domain/patch-diff";
import {
  parseQuestionPatch,
  PATCH_SCHEMA_VERSION,
  type QuestionPatch,
} from "@modules/agents/domain/question-patch";
import { deleteNode } from "@modules/document-tree/application/mutate-tree";

import type { McpServices } from "../infrastructure/mcp-services";
import { defineTool, McpToolError } from "./tool-kit";

/**
 * O poder 3 (ADR 0015): **editar questões**.
 *
 * A edição entra pelo mesmo `applyQuestionPatch` que aplica a proposta do agente interno: a
 * revisão do estado anterior é gravada na mesma transação (o histórico vale, e dá para desfazer
 * pelo app), as regras do gabarito por tipo valem, e a questão é revalidada depois. O LaTeX novo é
 * compilado **antes**: texto que não compila não é gravado.
 *
 * Apagar só manda para a lixeira. Não há ferramenta que apague de vez, apague livro ou biblioteca,
 * nem que importe.
 */

const SUMMARY = "Edição feita pela IA (servidor MCP)";

export function registerEditTools(server: McpServer, services: McpServices): void {
  defineTool(server, {
    name: "editar_questao",
    title: "Editar uma questão",
    description:
      "Altera uma questão (ou subquestão: use o id dela). Informe só o que muda; o resto fica como está. " +
      "O LaTeX novo é compilado antes de gravar: se não compilar, nada é gravado e a resposta traz os erros. " +
      "Cada edição fica no histórico de revisões da questão (dá para desfazer no app). " +
      "Alternativas são endereçadas pelo id (veja ver_questao), nunca pela letra. " +
      "Em questão de uma correta só, marcar uma alternativa como correta desmarca as outras. " +
      "'etiquetas_adicionar' e 'etiquetas_remover' mexem nas etiquetas sem tocar nas demais.",
    input: {
      questao_id: z.string().min(1).describe("Id da questão (veja buscar_questoes)."),
      enunciado: z.string().max(200_000).optional().describe("Novo enunciado, em LaTeX."),
      resposta: z.string().max(200_000).optional().describe("Nova resposta final (sem o caminho), em LaTeX."),
      resolucao: z.string().max(200_000).optional().describe("Nova resolução passo a passo, em LaTeX."),
      complemento: z.string().max(200_000).optional().describe("Novo complemento, em LaTeX."),
      apelido: z.string().max(200).nullable().optional().describe("Apelido da questão; null apaga."),
      alternativas: z
        .array(
          z.object({
            id: z.string().min(1).describe("Id da alternativa (veja ver_questao)."),
            texto: z.string().max(50_000).optional().describe("Novo texto, em LaTeX."),
            correta: z.boolean().optional().describe("Marcar ou desmarcar como correta."),
          }),
        )
        .max(64)
        .optional()
        .describe("Alternativas a alterar, por id."),
      ordem_alternativas: z
        .array(z.string().min(1))
        .min(2)
        .max(64)
        .optional()
        .describe("Os ids de TODAS as alternativas na nova ordem."),
      etiquetas_adicionar: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
      etiquetas_remover: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
      dificuldade: z
        .union([z.literal(0), z.literal(2), z.literal(5), z.literal(7), z.literal(10)])
        .optional()
        .describe("Dificuldade: 0 muito fácil, 2 fácil, 5 médio, 7 difícil, 10 muito difícil."),
      ano: z.number().int().min(1900).max(2100).nullable().optional(),
      banca: z.string().max(200).nullable().optional(),
      instituicao: z.string().max(200).nullable().optional(),
      motivo: z
        .string()
        .max(300)
        .optional()
        .describe("Uma frase sobre o que mudou e por quê; vai para o histórico."),
    },
    idempotent: true,
    run: async (input) => {
      const state = await services.readState(input.questao_id);
      if (state === null) throw new McpToolError("Não encontrei esta questão.");

      const fields = (
        [
          ["statementLatex", input.enunciado],
          ["answerLatex", input.resposta],
          ["solutionLatex", input.resolucao],
          ["complementLatex", input.complemento],
          ["nickname", input.apelido === null ? "" : input.apelido],
        ] as const
      ).flatMap(([field, value]) => (value === undefined ? [] : [{ field, value }]));

      const metadata = {
        ...(input.dificuldade === undefined ? {} : { difficulty: input.dificuldade }),
        ...(input.ano === undefined ? {} : { year: input.ano }),
        ...(input.banca === undefined ? {} : { board: input.banca }),
        ...(input.instituicao === undefined ? {} : { institution: input.instituicao }),
      };

      let tags: string[] | undefined;
      if (input.etiquetas_adicionar !== undefined || input.etiquetas_remover !== undefined) {
        const remove = new Set(input.etiquetas_remover ?? []);
        tags = [...new Set([...state.tags, ...(input.etiquetas_adicionar ?? [])])].filter(
          (name) => !remove.has(name),
        );
      }

      const patch: QuestionPatch = parseQuestionPatch({
        schemaVersion: PATCH_SCHEMA_VERSION,
        summary: input.motivo?.trim() || SUMMARY,
        fields,
        options: (input.alternativas ?? []).map((option) => ({
          optionId: option.id,
          ...(option.texto === undefined ? {} : { statementLatex: option.texto }),
          ...(option.correta === undefined ? {} : { isCorrect: option.correta }),
        })),
        ...(input.ordem_alternativas === undefined
          ? {}
          : { reorder: { optionIds: input.ordem_alternativas } }),
        ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
        ...(tags === undefined ? {} : { tags: { names: tags } }),
      });

      const changes = diffPatch(state, patch);
      if (changes.length === 0) {
        return { text: "Nada mudou: os valores informados já são os da questão." };
      }

      // O LaTeX novo precisa compilar antes de ser gravado.
      const touchesLatex = changes.some((change) => change.latex || change.kind === "option");
      if (touchesLatex) {
        const check = await services.latex.check(input.questao_id, {
          ...(input.enunciado === undefined ? {} : { statementLatex: input.enunciado }),
          ...(input.resposta === undefined ? {} : { answerLatex: input.resposta }),
          ...(input.resolucao === undefined ? {} : { solutionLatex: input.resolucao }),
          ...(input.complemento === undefined ? {} : { complementLatex: input.complemento }),
          optionTexts: Object.fromEntries(
            (input.alternativas ?? []).flatMap((option) =>
              option.texto === undefined ? [] : [[option.id, option.texto] as const],
            ),
          ),
        });
        if (!check.ok) {
          throw new McpToolError(
            "O LaTeX novo não compila, então NADA foi gravado. Erros:\n" +
              check.problems.map((problem) => `- ${problem}`).join("\n") +
              "\nCorrija e chame editar_questao de novo.",
          );
        }
      }

      const result = await applyQuestionPatch(
        services.patches,
        {
          questionId: input.questao_id,
          patch,
          approvedChangeIds: changes.map((change) => change.id),
          origin: "AGENT",
        },
        services.validation,
      );

      return {
        text:
          `Questão atualizada (revisão nº ${result.revisionNumber} no histórico).\n` +
          `Alterado: ${changes.map((change) => change.label).join("; ")}.` +
          (result.stale.length > 0 ? `\nAtenção: ${result.stale.length} mudança(s) não se aplicaram porque a questão mudou.` : ""),
      };
    },
  });

  defineTool(server, {
    name: "apagar_questao",
    title: "Mandar uma questão para a lixeira",
    description:
      "Manda a questão (e as subquestões dela) para a LIXEIRA do app: ela some das telas e das buscas, mas pode ser restaurada na tela Lixeira. " +
      "Não apaga de verdade. Uma questão que está numa prova continua referenciada pela prova até a lixeira ser esvaziada no app.",
    input: { questao_id: z.string().min(1).describe("Id da questão.") },
    destructive: true,
    idempotent: true,
    run: async ({ questao_id }) => {
      const place = await services.questionReader.locate(questao_id);
      if (place === null) {
        throw new McpToolError("Não encontrei esta questão na árvore (ou ela já está na lixeira).");
      }
      const removed = await deleteNode(
        { reader: services.tree, writer: services.tree },
        place.publicationId,
        place.nodeId,
      );
      return {
        text: `Enviado para a lixeira: ${removed.length} nó(s) (a questão e o que havia dentro dela). Restaure em ${services.baseUrl}/lixeira.`,
      };
    },
  });
}
