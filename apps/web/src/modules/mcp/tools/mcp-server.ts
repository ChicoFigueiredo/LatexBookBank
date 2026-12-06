import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { McpServices } from "../infrastructure/mcp-services";
import { registerAssemblyTools } from "./montar";
import { registerConsultTools } from "./consultar";
import { registerEditTools } from "./editar";
import { registerReviewTools } from "./revisar";

/**
 * O servidor MCP do LatexBookBank (ADR 0015): um por requisição, sem estado.
 *
 * Streamable HTTP sem sessão: nenhum estado vive no processo entre duas chamadas, e por isso um
 * reinício do servidor (ou do túnel) não derruba a conexão do claude.ai.
 */
export const SERVER_INSTRUCTIONS = [
  "Banco de questões de matemática (LaTeX) do professor. Tudo em português.",
  "Comece por listar_bibliotecas, depois listar_livros; busque com buscar_questoes e leia com ver_questao.",
  "Provas e listas guardam referências a questões: monte com criar_prova e adicionar_questao_na_prova e entregue o link devolvido.",
  "Editar usa editar_questao: o LaTeX é compilado antes de gravar e cada edição fica no histórico. apagar_questao só manda para a lixeira.",
  "As filas de revisão (resolucao, captura, subquestoes) pedem ver_questao_para_revisar, que traz a imagem do livro; confira o texto com ela, corrija se preciso e use marcar_como_revisada.",
  "Em LaTeX, o texto tem acentos normais; não escape caracteres já corretos.",
].join("\n");

export function buildMcpServer(services: McpServices, version: string): McpServer {
  const server = new McpServer(
    { name: "latexbookbank", version },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerConsultTools(server, services);
  registerAssemblyTools(server, services);
  registerEditTools(server, services);
  registerReviewTools(server, services);
  return server;
}
