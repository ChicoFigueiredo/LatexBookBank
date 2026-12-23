/** `livros/publicacoes.json` do Math Derive: publicação do LBB → pasta do livro (e o perfil). */

export interface PublicationEntry {
  readonly pasta: string;
  readonly perfil?: string;
  readonly letrasColadas?: string;
}

export function publicationEntry(text: string, publicationId: string): PublicationEntry | null {
  const table = (JSON.parse(text) as { publicacoes?: Record<string, unknown> }).publicacoes ?? {};
  const value = table[publicationId];
  if (typeof value === "string") return { pasta: value };
  if (typeof value !== "object" || value === null) return null;
  const { pasta, perfil, letras_coladas: glued } = value as Record<string, unknown>;
  if (typeof pasta !== "string") return null;
  return {
    pasta,
    ...(typeof perfil === "string" ? { perfil } : {}),
    ...(typeof glued === "string" ? { letrasColadas: glued } : {}),
  };
}

/** Inclui a publicação no fim da tabela, sem reformatar as outras linhas. */
export function addPublication(text: string, publicationId: string, entry: PublicationEntry): string {
  if (publicationEntry(text, publicationId) !== null) return text;
  const end = /(\S)(\s*\n\s*\}\s*\n\}\s*)$/.exec(text);
  if (end === null) throw new Error("publicacoes.json em formato inesperado: inclua a publicação à mão");
  const value = entry.perfil
    ? `{"pasta": ${JSON.stringify(entry.pasta)}, "perfil": ${JSON.stringify(entry.perfil)}}`
    : JSON.stringify(entry.pasta);
  const comma = end[1] === "{" ? "" : ",";
  const out = `${text.slice(0, end.index + 1)}${comma}\n    ${JSON.stringify(publicationId)}: ${value}${end[2]}`;
  JSON.parse(out);
  return out;
}
