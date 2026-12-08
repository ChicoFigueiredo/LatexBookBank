import "server-only";

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import type { AppEnv } from "@shared/config/env";

import { parsePublicationMap, type PublicationMap } from "../domain/acervo";

/**
 * O que o envio ao Acervo de Células lê da máquina: a chave (do ambiente ou de um arquivo) e o
 * `livros/publicacoes.json` do Math Derive (só leitura). A chave nunca é impressa; o erro de arquivo
 * ilegível nomeia o caminho, não o conteúdo.
 */

const expandHome = (file: string): string => (file === "~" || file.startsWith("~/") ? path.join(homedir(), file.slice(1)) : file);

export async function readAcervoKey(env: Pick<AppEnv, "mathAcervoKey" | "mathAcervoKeyFile">): Promise<string> {
  if (env.mathAcervoKey !== null) return env.mathAcervoKey;
  if (env.mathAcervoKeyFile === null) {
    throw new Error("Sem chave do acervo: defina MATH_ACERVO_KEY_FILE (o arquivo com a chave) ou MATH_ACERVO_KEY.");
  }
  const file = expandHome(env.mathAcervoKeyFile);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`Não consegui ler o arquivo da chave do acervo (${file}).`);
  }
  const key = text.trim();
  if (key === "") throw new Error(`O arquivo da chave do acervo (${file}) está vazio.`);
  return key;
}

/** `<MATH_DERIVE_DIR>/livros/publicacoes.json`. */
export async function loadPublicationMap(mathDeriveDir: string): Promise<PublicationMap> {
  const file = path.join(mathDeriveDir, "livros", "publicacoes.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`Não consegui ler ${file} (o mapeamento publicação → livro do Math Derive).`);
  }
  return parsePublicationMap(text);
}
