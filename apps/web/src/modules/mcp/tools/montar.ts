import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  addQuestionToAssessment,
  AssessmentNotFoundError,
  createAssessment,
  moveQuestionInAssessment,
  removeQuestionFromAssessment,
} from "@modules/assessments/application/manage-assessments";
import { listAssessments } from "@modules/assessments/infrastructure/prisma-assessment-repository";

import type { McpServices } from "../infrastructure/mcp-services";
import { defineTool, McpToolError } from "./tool-kit";

/**
 * O poder 2 (ADR 0015): **montar listas e provas**, pelo módulo de avaliações — criar, adicionar,
 * remover, reordenar. A prova guarda **referências**: tirar uma questão dela não toca na questão.
 *
 * Fica de fora o que apaga a prova (há variantes sorteadas, que são o gabarito de uma prova talvez
 * já impressa) e o que compila o PDF: o link da prova leva à tela que gera as versões em LaTeX.
 */
const REFUSALS = {
  foreign: "Esta questão é de outra biblioteca: uma prova só reúne questões da própria biblioteca.",
  in_trash: "Esta questão está na lixeira. Restaure-a no app antes de pôr numa prova.",
  subquestion:
    "Esta é uma subquestão. Adicione a questão-pai (o id dela aparece em ver_questao): ela leva as subquestões juntas.",
  already: "Esta questão já está na prova.",
  no_section: "A prova não tem seção para receber a questão. Abra-a no app para criar uma.",
} as const;

const link = (services: McpServices, assessmentId: string): string =>
  `${services.baseUrl}/avaliacoes/${assessmentId}`;

export function registerAssemblyTools(server: McpServer, services: McpServices): void {
  defineTool(server, {
    name: "listar_provas",
    title: "Listar provas e listas",
    description:
      "Lista as provas e listas de exercícios (avaliações) de uma biblioteca, com o id, quantas questões têm e as variantes já sorteadas.",
    input: { biblioteca_id: z.string().min(1).describe("Id da biblioteca (veja listar_bibliotecas).") },
    readOnly: true,
    run: async ({ biblioteca_id }) => {
      if ((await services.libraries.findById(biblioteca_id)) === null) {
        throw new McpToolError("Não encontrei esta biblioteca. Veja listar_bibliotecas.");
      }
      const list = await listAssessments(biblioteca_id);
      if (list.length === 0) return { text: "Esta biblioteca não tem provas nem listas." };
      return {
        text: list
          .map(
            (item) =>
              `- ${item.title} · id: ${item.id} · ${item.questionCount} questão(ões)` +
              (item.variantLabels.length > 0 ? ` · variantes: ${item.variantLabels.join(", ")}` : "") +
              ` · ${link(services, item.id)}`,
          )
          .join("\n"),
      };
    },
  });

  defineTool(server, {
    name: "criar_prova",
    title: "Criar uma prova ou lista",
    description:
      "Cria uma prova (ou lista de exercícios) vazia numa biblioteca e devolve o id e o link no site. Depois, use adicionar_questao_na_prova.",
    input: {
      biblioteca_id: z.string().min(1).describe("Id da biblioteca onde a prova fica."),
      titulo: z.string().trim().min(1).max(200).describe("Título da prova."),
      subtitulo: z.string().trim().max(300).optional().describe("Subtítulo (turma, data...)."),
      observacoes: z.string().trim().max(2000).optional().describe("Instruções para quem faz a prova."),
    },
    run: async ({ biblioteca_id, titulo, subtitulo, observacoes }) => {
      if ((await services.libraries.findById(biblioteca_id)) === null) {
        throw new McpToolError("Não encontrei esta biblioteca. Veja listar_bibliotecas.");
      }
      const created = await createAssessment(services.assessments, {
        workspaceId: biblioteca_id,
        title: titulo,
        subtitle: subtitulo || null,
        notes: observacoes || null,
      });
      return { text: `Prova criada. id: ${created.id}\nAbra em: ${link(services, created.id)}` };
    },
  });

  defineTool(server, {
    name: "ver_prova",
    title: "Ver as questões de uma prova",
    description:
      "Mostra a prova: título, as questões na ordem (com a posição, os pontos e o começo do enunciado), as variantes sorteadas e o link no site.",
    input: { prova_id: z.string().min(1).describe("Id da prova (veja listar_provas).") },
    readOnly: true,
    run: async ({ prova_id }) => {
      const assessment = await services.assessments.find(prova_id);
      if (assessment === null) throw new AssessmentNotFoundError(prova_id);

      const lines = [
        `# ${assessment.title}`,
        ...(assessment.subtitle ? [assessment.subtitle] : []),
        ...(assessment.notes ? [`Observações: ${assessment.notes}`] : []),
        `${assessment.items.length} questão(ões) · ${link(services, assessment.id)}`,
        "",
      ];
      for (const [index, item] of assessment.items.entries()) {
        const question = await services.questionReader.find(item.questionId);
        const text = (question?.statementLatex ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
        lines.push(
          `${index + 1}. id: ${item.questionId}${item.points === null ? "" : ` · ${item.points} pt`}` +
            `${question === null ? " · (questão não encontrada)" : ""} · ${text}`,
        );
      }
      return { text: lines.join("\n") };
    },
  });

  defineTool(server, {
    name: "adicionar_questao_na_prova",
    title: "Adicionar uma questão a uma prova",
    description:
      "Põe uma questão no fim da prova. A questão precisa ser da mesma biblioteca da prova e não estar na lixeira; subquestão avulsa não entra (adicione a questão-pai). A prova guarda uma referência, não uma cópia.",
    input: {
      prova_id: z.string().min(1).describe("Id da prova."),
      questao_id: z.string().min(1).describe("Id da questão (veja buscar_questoes)."),
    },
    idempotent: true,
    run: async ({ prova_id, questao_id }) => {
      const result = await addQuestionToAssessment(services.assessments, prova_id, questao_id);
      if (!result.added) {
        if (result.reason === "already") return { text: REFUSALS.already };
        throw new McpToolError(REFUSALS[result.reason]);
      }
      return { text: `Questão adicionada ao fim da prova. ${link(services, prova_id)}` };
    },
  });

  defineTool(server, {
    name: "remover_questao_da_prova",
    title: "Tirar uma questão de uma prova",
    description:
      "Tira a questão da prova. Só desfaz a referência: a questão continua no acervo, intacta.",
    input: {
      prova_id: z.string().min(1).describe("Id da prova."),
      questao_id: z.string().min(1).describe("Id da questão a tirar."),
    },
    idempotent: true,
    run: async ({ prova_id, questao_id }) => {
      const assessment = await services.assessments.find(prova_id);
      if (assessment === null) throw new AssessmentNotFoundError(prova_id);
      if (!assessment.items.some((item) => item.questionId === questao_id)) {
        return { text: "Essa questão já não está na prova." };
      }
      await removeQuestionFromAssessment(services.assessments, prova_id, questao_id);
      return { text: `Questão retirada da prova. ${link(services, prova_id)}` };
    },
  });

  defineTool(server, {
    name: "mover_questao_na_prova",
    title: "Reordenar uma questão na prova",
    description:
      "Muda a posição de uma questão dentro da prova (posição 1 é a primeira). As outras mantêm a ordem relativa.",
    input: {
      prova_id: z.string().min(1).describe("Id da prova."),
      questao_id: z.string().min(1).describe("Id da questão a mover."),
      posicao: z.number().int().min(1).max(1000).describe("Nova posição, a partir de 1."),
    },
    idempotent: true,
    run: async ({ prova_id, questao_id, posicao }) => {
      const settled = await moveQuestionInAssessment(
        services.assessments,
        prova_id,
        questao_id,
        posicao - 1,
      );
      return { text: `A questão agora é a de número ${settled + 1}. ${link(services, prova_id)}` };
    },
  });
}
