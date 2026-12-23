import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { NumericConvention } from "../domain/numeric-convention";

/** O texto das instruções de transcrição, na pasta do Math Derive. */
export async function loadInstructions(mathDeriveDir: string): Promise<string> {
  return readFile(join(mathDeriveDir, "livros", "instrucoes-transcricao.md"), "utf8");
}

/** O que o app acrescenta às instruções do Math Derive: a conversão de números não é da IA. */
export function conventionAddendum(convention: NumericConvention): string {
  const decimal = convention.decimal === "," ? "vírgula" : "ponto";
  const thousands =
    convention.thousands === "" ? "nenhum separador" : convention.thousands === "." ? "ponto" : convention.thousands === "," ? "vírgula" : "espaço";
  return [
    "",
    "## Adendo do LatexBookBank (vale sobre a seção 4, Números)",
    "",
    "**Não converta números.** Copie cada número exatamente como o item o imprime, no `latex`, no `unicode` e no",
    "`esperado`: o aplicativo traduz os separadores por código, antes de mandar ao motor. Ignore a instrução",
    "de trocar ponto por vírgula ou de tirar o separador de milhar.",
    `Neste livro o decimal é ${decimal} e o separador de milhar é ${thousands}.`,
    "",
    "Devolva o objeto JSON `{\"itens\": [...]}`, com um objeto por item recebido, na ordem deles, com o mesmo `id`.",
  ].join("\n");
}
