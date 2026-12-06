"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, Callout, EmptyState } from "@/design-system";

import { useAcervoStyles } from "../acervo-styles";
import { AppShell } from "../app-shell";

export interface ConnectionView {
  readonly id: string;
  readonly app: string;
  /** Já formatado no servidor: formatar no cliente quebra a hidratação na virada do minuto. */
  readonly createdLabel: string;
  readonly lastUsedLabel: string;
}

export interface ConnectionsScreenProps {
  readonly mcpUrl: string;
  readonly publicBaseUrlConfigured: boolean;
  readonly connections: readonly ConnectionView[];
}

const code = {
  display: "block",
  padding: "var(--space-2) var(--space-3)",
  background: "var(--surface-sunken)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-sm)",
  fontFamily: "var(--font-mono, monospace)",
  overflowX: "auto",
  whiteSpace: "pre",
} as const;

/**
 * Conexões de IA (ADR 0015): as conexões ativas, com "Revogar", e o passo a passo para o claude.ai
 * e para o Claude Code. Revogar vale na hora — todo pedido do MCP confere o token no banco.
 */
export function ConnectionsScreen({ mcpUrl, publicBaseUrlConfigured, connections }: ConnectionsScreenProps) {
  useAcervoStyles();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const revoke = async (connection: ConnectionView) => {
    if (!window.confirm(`Revogar o acesso de “${connection.app}”? Ele precisará pedir autorização de novo.`)) {
      return;
    }
    setBusy(connection.id);
    setError(null);
    try {
      const reply = await fetch(`/api/ai-connections/${encodeURIComponent(connection.id)}`, {
        method: "DELETE",
      });
      if (!reply.ok) {
        setError("Não deu para revogar. Tente de novo.");
        return;
      }
      router.refresh();
    } catch {
      setError("Não deu para falar com o servidor.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <AppShell activeModule="conexoes-ia" breadcrumb={[{ label: "Conexões de IA" }]}>
      <div className="lbb-acervo" style={{ maxWidth: "56rem" }}>
        <div className="lbb-greet">Sistema</div>
        <h1 className="lbb-greet-title">Conexões de IA</h1>
        <p className="lbb-book-sub" style={{ marginTop: 6, maxWidth: "48rem" }}>
          O LatexBookBank tem um servidor MCP: o claude.ai e o Claude Code, conectados a ele, consultam
          o acervo, montam provas, editam questões e percorrem as filas de revisão. Cada conexão
          nasce de uma autorização sua e pode ser revogada aqui.
        </p>

        {!publicBaseUrlConfigured && (
          <div style={{ marginTop: "var(--space-4)" }}>
            <Callout tone="warn" title="PUBLIC_BASE_URL não está configurada">
              O endereço abaixo é o local. Para o claude.ai alcançar o servidor, defina PUBLIC_BASE_URL
              (por exemplo, https://lbr.chicofigueiredo.com.br) em apps/web/.env.local e reinicie o app.
            </Callout>
          </div>
        )}

        {error && (
          <div style={{ marginTop: "var(--space-4)" }}>
            <Callout tone="danger" title="Não deu">
              {error}
            </Callout>
          </div>
        )}

        <h2 style={{ marginTop: "var(--space-6)" }}>Conexões ativas</h2>
        {connections.length === 0 ? (
          <EmptyState
            icon="sparkles"
            title="Nenhuma conexão ativa"
            description="Siga o passo a passo abaixo para conectar o claude.ai ou o Claude Code."
          />
        ) : (
          <ul style={{ display: "grid", gap: "var(--space-2)", listStyle: "none", padding: 0, margin: 0 }}>
            {connections.map((connection) => (
              <li key={connection.id} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                <strong>{connection.app}</strong>
                <span className="lbb-card-meta">
                  conectada {connection.createdLabel} · último uso: {connection.lastUsedLabel}
                </span>
                <span style={{ marginLeft: "auto" }}>
                  <Button
                    variant="danger"
                    size="sm"
                    loading={busy === connection.id}
                    onClick={() => void revoke(connection)}
                  >
                    Revogar
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}

        <h2 style={{ marginTop: "var(--space-6)" }}>Conectar o claude.ai</h2>
        <ol>
          <li>Abra Configurações → Conectores → Adicionar conector personalizado.</li>
          <li>
            Informe a URL: <code>{mcpUrl}</code>
          </li>
          <li>
            O claude.ai abrirá a tela de autorização do LatexBookBank (com a senha do site, se pedir).
            Confira o nome do aplicativo e clique em Permitir.
          </li>
        </ol>

        <h2 style={{ marginTop: "var(--space-6)" }}>Conectar o Claude Code</h2>
        <code style={code}>{`claude mcp add --transport http latexbookbank ${mcpUrl}`}</code>
        <p>
          Depois, dentro do Claude Code, rode <code>/mcp</code>, escolha latexbookbank e autentique: o
          navegador abre a mesma tela de autorização.
        </p>
      </div>
    </AppShell>
  );
}
