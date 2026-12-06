import { handleMcpRequest } from "@modules/mcp/infrastructure/mcp-http";
import { mcpHttpDeps } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * O servidor MCP do LatexBookBank (ADR 0015) — Streamable HTTP, sem sessão.
 *
 * Fica **fora** da senha do Caddy: quem protege é o token Bearer, conferido no banco a cada pedido.
 * O 401 é sempre `Bearer`, nunca `Basic` (o fail2ban da VPS bane por 401 com `Basic realm`).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const handle = (request: Request) => handleMcpRequest(request, mcpHttpDeps());

export { handle as GET, handle as POST, handle as DELETE };
