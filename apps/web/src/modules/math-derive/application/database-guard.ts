/**
 * A trava do lote (ADR 0018): a Conferência grava células em massa e, por engano, o endereço do
 * banco real é o padrão de todo script do app. Então o lote **recusa** um banco cujo nome não tenha
 * "copia" (a cópia de ensaio), a menos que receba `--aplicar` de propósito.
 */

/** O nome do arquivo do banco, de `file:./data/x.db` ou de um caminho; `null` se não for arquivo. */
export function databaseFileName(databaseUrl: string): string | null {
  if (!databaseUrl.startsWith("file:")) return null;
  const path = databaseUrl.slice("file:".length).split("?")[0] ?? "";
  const name = path.split("/").filter(Boolean).pop();
  return name ?? null;
}

const COPY = /c[oó]pia/i;

export type GuardVerdict = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

export function guardDatabase(databaseUrl: string, apply: boolean): GuardVerdict {
  if (apply) return { allowed: true };
  const name = databaseFileName(databaseUrl);
  if (name !== null && COPY.test(name)) return { allowed: true };
  return {
    allowed: false,
    reason:
      `o banco "${name ?? databaseUrl}" não tem "copia" no nome. A Conferência grava no banco; ` +
      "aponte DATABASE_URL para uma cópia (copia-*.db) ou passe --aplicar para gravar neste mesmo.",
  };
}
