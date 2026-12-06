import { NextResponse } from "next/server";

import { revokeConnection } from "@modules/mcp/application/connections";
import { oauthStore } from "@modules/mcp/infrastructure/oauth-wiring";

/**
 * Revoga uma conexão de IA (ADR 0015). Vale na hora: todo pedido do MCP confere o token no banco.
 * Atrás da senha do Caddy.
 */
export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, { params }: { params: Promise<{ grantId: string }> }) {
  const { grantId } = await params;
  await revokeConnection(oauthStore(), grantId, new Date());
  return NextResponse.json({ revoked: true });
}
