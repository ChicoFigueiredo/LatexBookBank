/**
 * Gera o Notebook de Capítulo (ADR 0027) com os arquivos do PR no math-derive. Só lê o banco.
 *
 *   bun --conditions=react-server run scripts/gerar-notebook.ts <publicationId> [--capitulo N] --saida <dir>
 *   bun --conditions=react-server run scripts/gerar-notebook.ts <publicationId> --capitulo N --pr --dry-run
 *
 *     --saida DIR      grava os arquivos em DIR, no layout do repositório (`livros/<pasta>/…`)
 *     --pr --dry-run   prepara a branch num clone próprio do math-derive e mostra o que o PR teria;
 *                      não faz push nem abre PR (o envio real não existe ainda)
 *     --clone DIR      o clone do LBB (padrão: ~/lbb-ensaios/math-derive-envio)
 *     --motor BIN      o `rodada_livro` (padrão: o do clone, se compilado); `--sem-motor` usa os
 *                      vereditos do banco e gera o notebook sem Saídas
 *     --celulas A,B    células de arquivos (`transcricao.json` ou `resultados.json`) em vez das do banco
 *     --pasta c/vNN    a pasta do livro que ainda não está no `publicacoes.json`
 *     --editor QUEM    vai no `envio.json`
 *
 * O banco é o de DATABASE_URL.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { generateChapterNotebooks, type GeneratedChapter } from "../src/modules/math-derive/application/generate-chapter-notebook.ts";
import { parseCellSources } from "../src/modules/math-derive/domain/cell-files.ts";
import { profileOf } from "../src/modules/math-derive/domain/numeric-convention.ts";
import { addPublication, publicationEntry, type PublicationEntry } from "../src/modules/math-derive/domain/publications-file.ts";
import { MathDeriveClone, readIfExists, writeFiles } from "../src/modules/math-derive/infrastructure/math-derive-clone.ts";
import { PrismaNotebookStore } from "../src/modules/math-derive/infrastructure/prisma-notebook-store.ts";
import { RodadaLivroNotebookEngine } from "../src/modules/math-derive/infrastructure/rodada-livro-notebook-engine.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    capitulo: { type: "string" },
    saida: { type: "string" },
    pr: { type: "boolean" },
    "dry-run": { type: "boolean" },
    clone: { type: "string" },
    motor: { type: "string" },
    "sem-motor": { type: "boolean" },
    celulas: { type: "string" },
    pasta: { type: "string" },
    editor: { type: "string" },
  },
});

const publicationId = positionals[0];
if (!publicationId || (!values.saida && !values.pr)) {
  throw new Error("uso: gerar-notebook.ts <publicationId> [--capitulo N] (--saida DIR | --pr --dry-run)");
}
if (values.pr && !values["dry-run"]) throw new Error("O envio real ainda não existe: use --pr --dry-run");

const clone = new MathDeriveClone(values.clone ?? path.join(homedir(), "lbb-ensaios/math-derive-envio"));
await clone.prepare();

const store = new PrismaNotebookStore();
let publications = await clone.readMain("livros/publicacoes.json");
if (publications === null) throw new Error("livros/publicacoes.json não está na main do math-derive");
let added = false;
let entry: PublicationEntry | null = publicationEntry(publications, publicationId);
if (entry === null) {
  if (!values.pasta || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(values.pasta)) {
    throw new Error("Livro fora do publicacoes.json: diga a pasta com --pasta colecao/vNN");
  }
  const publication = await store.loadPublication(publicationId);
  if (publication === null) throw new Error(`Publicação ${publicationId} não encontrada`);
  entry = { pasta: values.pasta, perfil: profileOf(publication.convention) };
  publications = addPublication(publications, publicationId, entry);
  added = true;
}

const binary = values.motor ?? path.join(clone.dir, "target/release/examples/rodada_livro");
const engine = values["sem-motor"] || !existsSync(binary) ? null : new RodadaLivroNotebookEngine(binary);
if (engine === null) console.log("Sem motor: notebook sem Saídas, vereditos do banco.");

const sourcesByItem = values.celulas
  ? parseCellSources(await Promise.all(values.celulas.split(",").map((f) => readFile(f, "utf8"))))
  : undefined;

const chapters = await generateChapterNotebooks(
  {
    store,
    engine,
    // Na branch do PR vale a main; na saída em pasta, o que já foi gravado nela vale antes.
    readRepository: async (file) =>
      (values.saida ? await readIfExists(path.join(values.saida, file)) : null) ?? (await clone.readMain(file)),
  },
  {
    publicationId,
    entry,
    ...(values.capitulo ? { chapter: Number(values.capitulo) } : {}),
    ...(values.editor ? { editor: values.editor } : {}),
    ...(sourcesByItem ? { sourcesByItem } : {}),
  },
);

const describe = ({ summary, files }: GeneratedChapter): string =>
  [
    `capítulo ${summary.chapter}: ${summary.generated ? `${summary.calcCells} células de cálculo, ${summary.textCells} de texto` : "sem conta, sem notebook"}`,
    `  vereditos: ${JSON.stringify(summary.byVerdict)}`,
    `  sem fórmula: ${summary.withoutFormula.length} · sem célula ainda: ${summary.pending.length} · divergências sem causa: ${summary.uncaused.length}`,
    `  arquivos: ${files.size}`,
  ].join("\n");

for (const chapter of chapters) {
  console.log(describe(chapter));
  if (values.saida) await writeFiles(path.resolve(values.saida), chapter.files);
  if (!values.pr || !chapter.summary.generated) continue;

  const { summary } = chapter;
  const files = new Map(chapter.files);
  if (added) files.set("livros/publicacoes.json", publications);
  const slug = `cap${String(summary.chapter).padStart(2, "0")}`;
  const message = `Livros: ${entry.pasta} ${slug} pelo LatexBookBank`;
  const trailer = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
  console.log(`\n--- PR (ensaio, nada enviado) ---\nbranch: ${summary.branch} → main\ntítulo: ${message}`);
  console.log(await clone.commitBranch(summary.branch, files, `${message}\n\n${trailer}`));
  const runDir = path.dirname([...files.keys()].find((f) => f.endsWith("/envio.json")) as string);
  console.log(`casos.py (cópia descartável): ${await clone.validateRun(runDir, files)}`);
  console.log(
    [
      "corpo:",
      `Placar: ${JSON.stringify(summary.byVerdict)}`,
      summary.motorCauses.length ? "Causas do motor:" : "Sem causa de motor marcada.",
      ...summary.motorCauses.map((r) => `- ${r.chave}: ${r.nota_editor ?? "(sem nota)"}`),
      summary.uncaused.length || summary.pending.length
        ? `BLOQUEADO: ${summary.uncaused.length} divergências sem causa e ${summary.pending.length} itens sem célula.`
        : "Pronto para envio.",
    ].join("\n"),
  );
}
process.exit(0);
