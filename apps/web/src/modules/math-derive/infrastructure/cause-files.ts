import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { CauseExport } from "../application/export-causes";
import { proofCaseText, type ProofCase } from "../domain/cause-proposal";

/** Itens de um lote que um ajudante lê de uma vez. */
export const CAUSE_LOT_SIZE = 20;

const INSTRUCTIONS = `# Proposta de causa da divergência

Em cada \`lote-NN/divergencias.json\`, para cada célula: abra os PNG de \`paginas\` (o livro) e compare
com \`questao\`/\`item\` (o acervo), \`celula\` (a montagem) e \`saida\` (o motor). Grave
\`lote-NN/propostas.json\`, um array:

\`\`\`json
[{ "chaveCelula": "…", "causa": "captura|errata|transcricao|motor", "justificativa": "…",
   "campo": "enunciado|resposta|solucao", "textoCorrigido": "…", "respostaCerta": "…" }]
\`\`\`

- **captura**: o texto do acervo difere do livro. \`textoCorrigido\` é o \`campo\` **inteiro** já corrigido,
  em LaTeX, mexendo só no que está errado.
- **errata**: o livro está errado. \`respostaCerta\` é obrigatória.
- **transcricao**: a célula foi mal montada.
- **motor**: o livro, o acervo e a célula estão certos, e o Math Derive não lê ou erra a conta.

Sem ver o recorte, não proponha. Você propõe; quem marca é o dono.
`;

/** `<dir>/lote-NN/divergencias.json`, `<dir>/paginas/*.png` e as instruções do ajudante. */
export async function writeCauseExport(dir: string, exported: CauseExport): Promise<number> {
  await mkdir(dir, { recursive: true });
  for (const image of exported.images) {
    const file = join(dir, image.name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, image.png);
  }
  let lots = 0;
  for (let start = 0; start < exported.cells.length; start += CAUSE_LOT_SIZE) {
    const folder = join(dir, `lote-${String((lots += 1)).padStart(2, "0")}`);
    await mkdir(folder, { recursive: true });
    const cells = exported.cells.slice(start, start + CAUSE_LOT_SIZE);
    await writeFile(join(folder, "divergencias.json"), JSON.stringify(cells, null, 1), "utf8");
  }
  await writeFile(join(dir, "INSTRUCOES.md"), INSTRUCTIONS, "utf8");
  return lots;
}

/** Um `propostas.json`, ou a pasta da exportação (todos os `lote-NN/propostas.json`). */
export async function readProposalFiles(path: string): Promise<{ name: string; json: string }[]> {
  if (path.endsWith(".json")) return [{ name: path, json: await readFile(path, "utf8") }];
  const names = (await readdir(path)).filter((name) => /^lote-\d+$/.test(name)).sort();
  const out: { name: string; json: string }[] = [];
  for (const name of names) {
    try {
      out.push({ name, json: await readFile(join(path, name, "propostas.json"), "utf8") });
    } catch {
      console.log(`${name}: sem propostas.json`);
    }
  }
  return out;
}

export async function writeProofCases(dir: string, cases: ReadonlyMap<number, readonly ProofCase[]>): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (const [chapter, list] of cases) {
    const file = join(dir, `caso-de-prova-cap${String(chapter).padStart(2, "0")}.md`);
    await writeFile(file, proofCaseText(list), "utf8");
    files.push(file);
  }
  return files;
}
