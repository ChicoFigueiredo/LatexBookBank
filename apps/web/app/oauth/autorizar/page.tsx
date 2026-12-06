import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  authorizeFields,
  checkAuthorizeRequest,
  errorRedirect,
  extractAuthorizeParams,
  issueConsentTicket,
} from "@modules/mcp/application/authorize";
import { authorizeDeps } from "@modules/mcp/infrastructure/oauth-wiring";

export const metadata: Metadata = { title: "Autorizar acesso — LatexBookBank", robots: "noindex" };

/**
 * A tela de consentimento do OAuth (ADR 0015).
 *
 * **Atrás da senha do Caddy**: quem chega aqui já é o dono. A tela só mostra quem está pedindo e o
 * que poderá fazer, e deixa clicar em Permitir ou Negar. O clique vai para `/oauth/autorizar/decidir`,
 * onde o código nasce — nada nesta página emite credencial.
 *
 * Formulário HTML puro, sem JavaScript: a tela precisa funcionar e ser auditável sem o resto do app.
 */
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

const CAPABILITIES = [
  "Ler o acervo: bibliotecas, livros, a árvore de capítulos e as questões, com resolução e subquestões.",
  "Montar listas e provas: criar, adicionar, remover e reordenar questões.",
  "Editar questões: enunciado, alternativas, resposta, resolução e etiquetas (cada edição fica no histórico).",
  "Mandar questões para a lixeira (nunca apaga de vez, e não apaga livros nem bibliotecas).",
  "Percorrer as filas de revisão e ver a imagem do trecho do livro.",
] as const;

function toUrlParams(raw: SearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      out.append(key, entry);
    }
  }
  return out;
}

const hostOf = (value: string): string => {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
};

const card = {
  maxWidth: "34rem",
  margin: "var(--space-8) auto",
  padding: "var(--space-6)",
  background: "var(--surface-raised)",
  border: "1px solid var(--border-default)",
  borderRadius: "var(--radius-lg)",
} as const;

const button = (primary: boolean) =>
  ({
    padding: "var(--space-2) var(--space-4)",
    borderRadius: "var(--radius-md)",
    border: "1px solid var(--border-default)",
    background: primary ? "var(--accent)" : "transparent",
    color: primary ? "var(--on-accent)" : "var(--text-primary)",
    font: "inherit",
    cursor: "pointer",
  }) as const;

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const deps = authorizeDeps();
  const params = extractAuthorizeParams(toUrlParams(await searchParams));
  const check = await checkAuthorizeRequest(deps, params, { fetchMetadata: true });

  if (!check.ok && check.kind === "redirect") redirect(errorRedirect(deps.baseUrl, check));

  if (!check.ok) {
    return (
      <main style={card}>
        <h1 style={{ marginTop: 0, fontSize: "var(--text-page-title)" }}>Não foi possível autorizar</h1>
        <p>{check.message}</p>
      </main>
    );
  }

  const { client } = check.request;
  const ticket = issueConsentTicket(deps, check.request);

  return (
    <main style={card}>
      <h1 style={{ marginTop: 0, fontSize: "var(--text-page-title)" }}>
        Permitir que “{client.name}” acesse o LatexBookBank?
      </h1>

      <p>Este aplicativo poderá, em seu nome:</p>
      <ul style={{ paddingLeft: "1.25rem" }}>
        {CAPABILITIES.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>

      <p style={{ color: "var(--text-secondary)", fontSize: "var(--text-body-sm)" }}>
        {client.source === "cimd"
          ? `Endereço do aplicativo: ${hostOf(client.clientId)}. `
          : "Este aplicativo se registrou sozinho: confira se é o que você acabou de abrir. "}
        Depois da autorização, ele volta para {hostOf(check.request.redirectUri)}. Você pode
        desfazer o acesso a qualquer momento em Conexões de IA.
      </p>

      <form method="post" action="/oauth/autorizar/decidir" style={{ display: "flex", gap: "var(--space-3)" }}>
        {authorizeFields(params).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <input type="hidden" name="ticket" value={ticket} />
        <button type="submit" name="intent" value="allow" style={button(true)}>
          Permitir
        </button>
        <button type="submit" name="intent" value="deny" style={button(false)}>
          Negar
        </button>
      </form>
    </main>
  );
}
