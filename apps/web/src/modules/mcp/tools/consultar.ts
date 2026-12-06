import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getPublicationTree } from "@modules/document-tree/application/get-publication-tree";
import { nodeKindLabel } from "@modules/document-tree/domain/node-kind";
import { QUESTION_TYPES } from "@modules/questions/domain/question-type";
import { normalizeQuery, type SearchScope } from "@modules/questions/domain/search-query";

import type { McpServices } from "../infrastructure/mcp-services";
import { formatQuestion, typeLabel } from "./format";
import { defineTool, McpToolError } from "./tool-kit";

/**
 * O poder 1 (ADR 0015): **consultar**. Bibliotecas e livros, a árvore de um livro, a busca de
 * questões e a questão inteira. Nada aqui escreve.
 */
export function registerConsultTools(server: McpServer, services: McpServices): void {
  defineTool(server, {
    name: "listar_bibliotecas",
    title: "Listar bibliotecas",
    description:
      "Lista as bibliotecas do acervo (cada uma é um conjunto independente de livros, questões e provas), com o id e quantos livros têm. Comece por aqui: os outros comandos pedem o id da biblioteca.",
    input: {},
    readOnly: true,
    run: async () => {
      const libraries = await services.libraries.list();
      if (libraries.length === 0) return { text: "O acervo não tem nenhuma biblioteca." };
      return {
        text: libraries
          .map(
            (library) =>
              `- ${library.name} · id: ${library.id} · ${library.publicationCount} livro(s)` +
              (library.description ? ` · ${library.description}` : ""),
          )
          .join("\n"),
      };
    },
  });

  defineTool(server, {
    name: "listar_livros",
    title: "Listar livros de uma biblioteca",
    description:
      "Lista os livros (livros, apostilas, provas) de uma biblioteca, com o id, o apelido e o tamanho da árvore. Use o id do livro em ver_arvore_do_livro e buscar_questoes.",
    input: { biblioteca_id: z.string().min(1).describe("Id da biblioteca (veja listar_bibliotecas).") },
    readOnly: true,
    run: async ({ biblioteca_id }) => {
      const library = await services.libraries.findById(biblioteca_id);
      if (library === null) throw new McpToolError("Não encontrei esta biblioteca. Veja listar_bibliotecas.");

      const books = await services.publications.listByWorkspaceId(biblioteca_id);
      if (books.length === 0) return { text: `A biblioteca "${library.name}" não tem livros.` };
      return {
        text:
          `Livros de "${library.name}":\n` +
          books
            .map(
              (book) =>
                `- ${book.title}${book.nickname ? ` (${book.nickname})` : ""} · id: ${book.id}` +
                `${book.publisher ? ` · ${book.publisher}` : ""} · ${book.nodeCount} nó(s) na árvore`,
            )
            .join("\n"),
      };
    },
  });

  defineTool(server, {
    name: "ver_arvore_do_livro",
    title: "Ver a árvore (capítulos) de um livro",
    description:
      "Mostra a estrutura de um livro: partes, capítulos, seções e, se pedido, as questões de cada um, com o id de cada nó. O id de um capítulo serve de filtro em buscar_questoes. Para um livro grande, use no_id (um capítulo) e profundidade.",
    input: {
      livro_id: z.string().min(1).describe("Id do livro (veja listar_livros)."),
      no_id: z.string().optional().describe("Mostrar só este capítulo/seção e o que há dentro dele."),
      profundidade: z
        .number()
        .int()
        .min(1)
        .max(10)
        .default(3)
        .describe("Quantos níveis descer a partir do início (padrão 3)."),
      incluir_questoes: z
        .boolean()
        .default(false)
        .describe("Listar também as questões de cada nó (padrão: só a contagem)."),
    },
    readOnly: true,
    run: async ({ livro_id, no_id, profundidade, incluir_questoes }) => {
      const book = await services.publications.findById(livro_id);
      if (book === null) throw new McpToolError("Não encontrei este livro. Veja listar_livros.");

      const all = await getPublicationTree(services.tree, livro_id);

      let from = 0;
      let nodes = all;
      if (no_id !== undefined) {
        from = all.findIndex((node) => node.id === no_id);
        if (from < 0) throw new McpToolError("Não encontrei este nó no livro.");
        const root = all[from]!;
        let end = from + 1;
        while (end < all.length && all[end]!.depth > root.depth) end += 1;
        nodes = all.slice(from, end);
      }
      const baseDepth = nodes[0]?.depth ?? 0;

      // Quantas questões (de primeiro nível) há dentro de cada nó, sem contar subquestões.
      const counts = new Map<string, number>();
      const stack: { id: string; depth: number }[] = [];
      for (const node of nodes) {
        while (stack.length > 0 && stack[stack.length - 1]!.depth >= node.depth) stack.pop();
        if (node.question !== null && node.subquestionLabel === null) {
          for (const ancestor of stack) counts.set(ancestor.id, (counts.get(ancestor.id) ?? 0) + 1);
        }
        stack.push({ id: node.id, depth: node.depth });
      }

      const lines: string[] = [`Árvore de "${book.title}" (${nodes.length} nó(s)):`];
      for (const node of nodes) {
        const relative = node.depth - baseDepth;
        if (relative >= profundidade) continue;
        const isQuestion = node.question !== null;
        if (isQuestion && !incluir_questoes) continue;
        if (isQuestion && node.subquestionLabel !== null) continue;

        const pad = "  ".repeat(relative);
        if (isQuestion) {
          lines.push(`${pad}- questão ${node.originalLabel ?? ""} · id da questão: ${node.question!.id} · ${typeLabel(node.question!.type)} · ${node.title}`.replace("questão  ·", "questão ·"));
        } else {
          const total = counts.get(node.id) ?? 0;
          lines.push(
            `${pad}- ${nodeKindLabel(node.kind)}: ${node.title} · id do nó: ${node.id}` +
              (total > 0 ? ` · ${total} questão(ões)` : ""),
          );
        }
      }
      return { text: lines.join("\n") };
    },
  });

  defineTool(server, {
    name: "buscar_questoes",
    title: "Buscar questões",
    description:
      "Busca questões do acervo. Todos os filtros são opcionais e se combinam (E). O texto procura no enunciado, no apelido e no título. 'etiquetas' exige todas as informadas. Devolve o id, o tipo, onde a questão está e um trecho; use ver_questao para ler uma inteira. A busca inclui subquestões.",
    input: {
      texto: z.string().max(200).optional().describe("Texto a procurar no enunciado/apelido."),
      biblioteca_id: z.string().optional().describe("Só esta biblioteca."),
      livro_id: z.string().optional().describe("Só este livro."),
      capitulo_id: z
        .string()
        .optional()
        .describe("Só este capítulo/seção e o que há dentro (id do nó; exige livro_id)."),
      tipo: z.enum(QUESTION_TYPES).optional().describe("Tipo da questão."),
      etiquetas: z
        .array(z.string().min(1).max(80))
        .max(10)
        .optional()
        .describe("Etiquetas (tags) que a questão precisa ter, todas."),
      a_revisar: z
        .boolean()
        .optional()
        .describe("Só as que uma máquina escreveu (scan ou reconhecimento) e ninguém conferiu."),
      limite: z.number().int().min(1).max(50).default(20).describe("Quantos resultados (padrão 20)."),
      deslocamento: z.number().int().min(0).max(100_000).default(0).describe("Pular os N primeiros."),
    },
    readOnly: true,
    run: async (input) => {
      const scope = await scopeOf(services, input);

      const query = normalizeQuery({
        text: input.texto ?? "",
        tags: input.etiquetas ?? [],
        types: input.tipo === undefined ? [] : [input.tipo],
        toReview: input.a_revisar === true,
        limit: input.limite,
        offset: input.deslocamento,
      });

      const result = await services.search.search({ ...query, scope });
      if (result.hits.length === 0) return { text: "Nenhuma questão encontrada com esses filtros." };

      const lines = result.hits.map(
        (hit) =>
          `- ${hit.id} · ${typeLabel(hit.type)} · ${hit.title}\n` +
          `  ${hit.where ?? "(sem livro)"}${hit.tags.length > 0 ? ` · etiquetas: ${hit.tags.join(", ")}` : ""}\n` +
          `  ${hit.excerpt}`,
      );
      const more = result.hasMore
        ? `\n\nHá mais resultados: repita com deslocamento=${input.deslocamento + input.limite}.`
        : "";
      return { text: `${result.hits.length} resultado(s):\n${lines.join("\n")}${more}` };
    },
  });

  defineTool(server, {
    name: "ver_questao",
    title: "Ver uma questão inteira",
    description:
      "Mostra uma questão completa: enunciado (LaTeX), alternativas com a correta marcada e o id de cada uma, resposta, resolução, complemento, etiquetas, subquestões (com as suas) e onde ela está no livro. Os ids que aparecem servem a editar_questao e aos outros comandos.",
    input: { questao_id: z.string().min(1).describe("Id da questão (veja buscar_questoes).") },
    readOnly: true,
    run: async ({ questao_id }) => {
      const question = await services.questionReader.find(questao_id);
      if (question === null) throw new McpToolError("Não encontrei esta questão.");
      return { text: formatQuestion(question) };
    },
  });
}

/** Biblioteca, livro e capítulo viram o escopo da busca; id inexistente é erro, e não "zero resultados". */
async function scopeOf(
  services: McpServices,
  input: { biblioteca_id?: string | undefined; livro_id?: string | undefined; capitulo_id?: string | undefined },
): Promise<SearchScope> {
  const scope: { workspaceId?: string; publicationId?: string; nodeIds?: readonly string[] } = {};

  if (input.biblioteca_id !== undefined) {
    if ((await services.libraries.findById(input.biblioteca_id)) === null) {
      throw new McpToolError("Não encontrei esta biblioteca. Veja listar_bibliotecas.");
    }
    scope.workspaceId = input.biblioteca_id;
  }
  if (input.livro_id !== undefined) {
    if ((await services.publications.findById(input.livro_id)) === null) {
      throw new McpToolError("Não encontrei este livro. Veja listar_livros.");
    }
    scope.publicationId = input.livro_id;
  }
  if (input.capitulo_id !== undefined) {
    if (input.livro_id === undefined) {
      throw new McpToolError("capitulo_id precisa vir com livro_id.");
    }
    const ids = await services.questionReader.nodeIdsUnder(input.livro_id, input.capitulo_id);
    if (ids === null) throw new McpToolError("Não encontrei este capítulo no livro. Veja ver_arvore_do_livro.");
    scope.nodeIds = ids;
  }
  return scope;
}

export { scopeOf };
