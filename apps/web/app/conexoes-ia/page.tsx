import { env as appEnv } from "@/shared/config/env";
import { relativeTime } from "@/shared/format/relative-time";
import { listConnections } from "@modules/mcp/application/connections";
import { oauthStore } from "@modules/mcp/infrastructure/oauth-wiring";

import { ConnectionsScreen } from "./connections-screen";

/**
 * Conexões de IA (ADR 0015): quem está conectado ao servidor MCP e como conectar o claude.ai e o
 * Claude Code. Server Component: o "há 3 h" é formatado aqui, para a hidratação não divergir.
 */
export const dynamic = "force-dynamic";

export default async function AiConnectionsPage() {
  const env = appEnv();
  const now = new Date();
  const grants = await listConnections(oauthStore(), now);

  return (
    <ConnectionsScreen
      mcpUrl={`${env.publicBaseUrl}/api/mcp`}
      publicBaseUrlConfigured={env.publicBaseUrlConfigured}
      connections={grants.map((grant) => ({
        id: grant.id,
        app: grant.clientName,
        createdLabel: relativeTime(grant.createdAt, now),
        lastUsedLabel: grant.lastUsedAt === null ? "nunca usada" : relativeTime(grant.lastUsedAt, now),
      }))}
    />
  );
}
