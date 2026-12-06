import { handleWellKnownHttp, wellKnownPreflight } from "@modules/mcp/infrastructure/oauth-http";
import { publicBaseUrl } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * Os documentos de descoberta do OAuth (ADR 0015), **fora** da senha do Caddy: o app cliente os lê
 * antes de ter credencial. Servem `oauth-protected-resource`, `oauth-authorization-server` e
 * `openid-configuration`, com ou sem o sufixo `/api/mcp` (RFC 9728 e 8414 acrescentam o caminho do
 * recurso, e os clientes sondam as duas formas).
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ doc: string; rest?: string[] }> };

export async function GET(_request: Request, { params }: Params) {
  const { doc, rest } = await params;
  return handleWellKnownHttp(publicBaseUrl(), doc, rest ?? []);
}

export function OPTIONS() {
  return wellKnownPreflight();
}
