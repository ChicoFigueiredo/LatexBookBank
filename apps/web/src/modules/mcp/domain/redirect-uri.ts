/**
 * Os `redirect_uri`: a comparação é **exata** (RFC 6749 §3.1.2.3). Só a porta de um endereço de
 * loopback pode variar (RFC 8252 §7.3), porque um app local, como o Claude Code, escolhe a porta a
 * cada sessão. A especificação do MCP só aceita https, ou http em loopback.
 */

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_LENGTH = 2048;

function parse(value: string): URL | null {
  if (value.length > MAX_LENGTH || /[\u0000-\u001f\u007f\s\\]/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isLoopback = (url: URL): boolean =>
  url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);

/** Vale no registro? https, ou http em loopback; sem fragmento nem usuário e senha. */
export function isAcceptableRedirectUri(value: string): boolean {
  const url = parse(value);
  if (url === null || value.includes("#") || url.username !== "" || url.password !== "") {
    return false;
  }
  return url.protocol === "https:" || isLoopback(url);
}

/** O `redirect_uri` do pedido é um dos registrados? */
export function matchesRegisteredRedirect(
  requested: string,
  registered: readonly string[],
): boolean {
  if (registered.includes(requested)) return true;

  const wanted = parse(requested);
  if (wanted === null || !isLoopback(wanted) || requested.includes("#")) return false;

  return registered.some((entry) => {
    const known = parse(entry);
    return (
      known !== null &&
      isLoopback(known) &&
      known.hostname === wanted.hostname &&
      known.pathname === wanted.pathname &&
      known.search === wanted.search
    );
  });
}
