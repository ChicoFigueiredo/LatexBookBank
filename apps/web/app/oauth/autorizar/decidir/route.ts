import { handleDecisionHttp } from "@modules/mcp/infrastructure/consent-http";
import { authorizeDeps } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * O clique em "Permitir" ou "Negar" (ADR 0015). **Atrás da senha do Caddy**: é o único lugar onde
 * um código de autorização nasce. Não mora em `/api/oauth`, que o Caddy deixa aberto.
 */
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleDecisionHttp(request, authorizeDeps());
}

export function GET(request: Request) {
  return handleDecisionHttp(request, authorizeDeps());
}
