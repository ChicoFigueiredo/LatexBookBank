import { handleRegisterHttp } from "@modules/mcp/infrastructure/oauth-http";
import { oauthHttpDeps } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * OAuth (ADR 0015): `/api/oauth/register`, **fora** da senha do Caddy. Não emite credencial por conta
 * própria: o código nasce só do clique do dono na tela de consentimento.
 */
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleRegisterHttp(request, oauthHttpDeps());
}

export function GET(request: Request) {
  return handleRegisterHttp(request, oauthHttpDeps());
}
