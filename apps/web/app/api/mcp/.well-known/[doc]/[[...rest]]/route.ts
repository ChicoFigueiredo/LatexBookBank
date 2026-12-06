import { handleWellKnownHttp, wellKnownPreflight } from "@modules/mcp/infrastructure/oauth-http";
import { publicBaseUrl } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * `/api/mcp/.well-known/<doc>`: a variante que o OpenID Connect Discovery sonda (o caminho do
 * recurso vem **antes** do `.well-known`). Mesmos documentos de `/.well-known/<doc>`.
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
