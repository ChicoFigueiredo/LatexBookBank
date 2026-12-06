import { NextResponse } from "next/server";

import { listConnections } from "@modules/mcp/application/connections";
import { oauthStore } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * As conexões de IA ativas (ADR 0015). **Atrás da senha do Caddy**, como o resto do app: só o dono
 * as vê. Nunca devolve token nem hash — só quem está conectado e desde quando.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const grants = await listConnections(oauthStore(), new Date());
  return NextResponse.json({
    connections: grants.map((grant) => ({
      id: grant.id,
      app: grant.clientName,
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    })),
  });
}
