import { aritmeticaItemPrompt } from "./profiles/aritmetica-item-prompt";

/**
 * Os prompts de visão que um perfil pode pedir para um item, pelo nome guardado em
 * `metadata.visionPrompt`. O nome, e não o texto, vai no item: são milhares de itens por livro, e o
 * texto do prompt pode melhorar sem regravar a varredura.
 */
const PROMPTS: Readonly<Record<string, (number: string | null) => string>> = {
  "aritmetica-item": aritmeticaItemPrompt,
};

export function visionPromptFor(key: unknown, number: string | null): string | undefined {
  return typeof key === "string" ? PROMPTS[key]?.(number) : undefined;
}
