import {
  decideAuthorization,
  extractAuthorizeParams,
  type AuthorizeDeps,
} from "../application/authorize";

/**
 * O clique do dono na tela de consentimento (ADR 0015): **a única rota que faz nascer um código**.
 *
 * Fica atrás da senha do Caddy — `/oauth/autorizar/decidir`, nunca sob `/api/oauth`, que é o
 * prefixo que o Caddy deixa abrir. Mesmo assim não confia nisso: o bilhete HMAC amarra o clique à
 * tela que o app abriu (cliente, endereço de volta, PKCE e `state`), e o `Sec-Fetch-Site` recusa o
 * formulário que veio de outro site (o `proxy.ts` já barra o `Origin` estranho).
 */

export const CONSENT_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
} as const;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Página de erro mínima: o pedido não tem para onde voltar, e o dono precisa ler o motivo. */
export function consentErrorPage(message: string, status = 400): Response {
  const html =
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Autorização do LatexBookBank</title>` +
    `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
    `<h1 style="font-size:1.25rem">Não foi possível autorizar</h1><p>${escapeHtml(message)}</p></body></html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...CONSENT_HEADERS },
  });
}

export async function handleDecisionHttp(
  request: Request,
  deps: AuthorizeDeps,
): Promise<Response> {
  if (request.method !== "POST") {
    return consentErrorPage("Use o botão da tela de autorização.", 405);
  }

  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") {
    return consentErrorPage("Este pedido não veio da tela de autorização do LatexBookBank.", 403);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return consentErrorPage("O formulário de autorização veio ilegível.");
  }

  const intent = form.get("intent");
  const ticket = form.get("ticket");
  if ((intent !== "allow" && intent !== "deny") || typeof ticket !== "string") {
    return consentErrorPage("A decisão não foi informada.");
  }

  const outcome = await decideAuthorization(deps, {
    params: extractAuthorizeParams(form),
    ticket,
    intent,
  });
  if (outcome.kind === "page") return consentErrorPage(outcome.message);

  // 303: o navegador volta ao app com GET, e o formulário não é reenviado.
  return new Response(null, {
    status: 303,
    headers: { Location: outcome.url, ...CONSENT_HEADERS },
  });
}
