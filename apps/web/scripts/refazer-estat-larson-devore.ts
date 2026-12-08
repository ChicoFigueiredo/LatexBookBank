/**
 * Refaz o Larson e Farber e o Devore no banco: apaga SÓ o que a aprovação gerou nas duas publicações (execuções, nós, âncoras,
 * questões) e roda `apply-estat-larson-devore.ts apply` de novo, com a leitura da visão vinda do cache (sem IA). As publicações,
 * o PDF fonte e a capa ficam.
 *
 *   REFAZER=yes DATABASE_URL=file:<banco> STORAGE_ROOT=<storage> CALIBRE_LIBRARY_ROOT=/mnt/e/Livros \
 *     bun --conditions=react-server run scripts/refazer-estat-larson-devore.ts <cache-dir> [--so-apagar]
 *
 * `<cache-dir>` tem os `book-*-v1.json` que o `ler` (ou o `export`) guardou. Com o app PARADO e o banco com backup.
 * Sem `REFAZER=yes` só conta o que apagaria. As correções da revisão voltam depois, pela chave, com
 * `/mnt/bak/LatexBookBank/ferramentas-sessao/revisao/aplica-correcoes.py`.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";

const url = process.env["DATABASE_URL"] ?? "";
if (!url.startsWith("file:")) throw new Error("DATABASE_URL (file:<banco>) é obrigatória");
const dbPath = url.replace(/^file:/, "").split("?")[0]!;
if (!existsSync(dbPath)) throw new Error(`banco não existe: ${dbPath}`);
const cacheDir = process.argv[2];
if (!cacheDir || cacheDir.startsWith("--")) throw new Error("uso: refazer-estat-larson-devore.ts <cache-dir> [--so-apagar]");

const LARSON = "dab93f15-b72b-4a50-a34d-dd106b670fb4";
const DEVORE = "5183fbc8-e249-49aa-ab60-44191e2cefee";
const PUBS = [LARSON, DEVORE] as const;
const STEPS: readonly (readonly [string, string, number, number])[] = [
  [LARSON, "book-larson-estatistica-v1", 1, 604],
  [LARSON, "book-larson-estatistica-respostas-v1", 605, 658],
  [DEVORE, "book-devore-estatistica-v1", 1, 679],
  [DEVORE, "book-devore-estatistica-respostas-v1", 680, 699],
];

const db = new Database(dbPath);
db.exec("PRAGMA busy_timeout = 120000; PRAGMA foreign_keys = ON;");
const marks = PUBS.map(() => "?").join(",");
const count = (sql: string): number => (db.query(sql).get(...PUBS) as { n: number }).n;
for (const id of PUBS) {
  const row = db.query("SELECT title FROM publications WHERE id = ?").get(id) as { title: string } | null;
  if (!row) throw new Error(`a publicação ${id} não existe neste banco`);
  console.log("publicação mantida:", id, "-", row.title);
}
for (const [, profile] of STEPS) {
  if (!existsSync(path.join(cacheDir, `${profile}.json`))) throw new Error(`falta o cache ${path.join(cacheDir, `${profile}.json`)}`);
}
console.log("banco:", dbPath);

const doomed = {
  runs: count(`SELECT count(*) n FROM scan_runs WHERE publicationId IN (${marks})`),
  nodes: count(`SELECT count(*) n FROM document_nodes WHERE publicationId IN (${marks})`),
  anchors: count(`SELECT count(*) n FROM source_anchors WHERE publicationId IN (${marks})`),
  questions: count(`SELECT count(DISTINCT questionId) n FROM document_nodes WHERE publicationId IN (${marks}) AND questionId IS NOT NULL`),
};
console.log("a apagar:", JSON.stringify(doomed));
if (process.env["REFAZER"] !== "yes") {
  console.log("ensaio: nada apagado. Rode com REFAZER=yes (app parado, banco com backup).");
  process.exit(0);
}

let t = performance.now();
db.exec("BEGIN IMMEDIATE");
try {
  db.exec("DROP TABLE IF EXISTS temp.refazer_q; DROP TABLE IF EXISTS temp.refazer_n");
  db.query(`CREATE TEMP TABLE refazer_q AS SELECT DISTINCT questionId id FROM document_nodes WHERE publicationId IN (${marks}) AND questionId IS NOT NULL`).run(...PUBS);
  db.query(`CREATE TEMP TABLE refazer_n AS SELECT id FROM document_nodes WHERE publicationId IN (${marks})`).run(...PUBS);
  const shared = (db.query(`SELECT count(*) n FROM document_nodes WHERE publicationId NOT IN (${marks}) AND questionId IN (SELECT id FROM refazer_q)`).get(...PUBS) as { n: number }).n;
  if (shared > 0) throw new Error(`${shared} nós de outros livros usam essas questões: nada apagado`);
  db.exec("DELETE FROM revisions WHERE (entityType = 'QUESTION' AND entityId IN (SELECT id FROM refazer_q)) OR (entityType = 'DOCUMENT_NODE' AND entityId IN (SELECT id FROM refazer_n))");
  db.query(`DELETE FROM scan_runs WHERE publicationId IN (${marks})`).run(...PUBS); // leva as páginas e os itens (CASCADE)
  db.query(`DELETE FROM document_nodes WHERE publicationId IN (${marks})`).run(...PUBS); // leva as âncoras do nó (CASCADE)
  db.exec("DELETE FROM questions WHERE id IN (SELECT id FROM refazer_q)"); // leva opções, tags e render jobs (CASCADE)
  db.query(`DELETE FROM source_anchors WHERE publicationId IN (${marks})`).run(...PUBS);
  db.exec("DROP TABLE temp.refazer_q; DROP TABLE temp.refazer_n");
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
console.log("apagado em", ((performance.now() - t) / 1000).toFixed(1), "s");
console.log(
  "sobrou nas duas publicações:",
  JSON.stringify({
    runs: count(`SELECT count(*) n FROM scan_runs WHERE publicationId IN (${marks})`),
    nodes: count(`SELECT count(*) n FROM document_nodes WHERE publicationId IN (${marks})`),
    anchors: count(`SELECT count(*) n FROM source_anchors WHERE publicationId IN (${marks})`),
    assets: count(`SELECT count(*) n FROM assets WHERE publicationId IN (${marks})`),
  }),
  "(assets = PDF, capa e os recortes de figura)",
);
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
if (process.argv.includes("--so-apagar")) process.exit(0);

// Refazer: a aplicação do cache, um passo por vez (o livro antes das respostas), aprovando.
t = performance.now();
for (const [publication, profile, from, to] of STEPS) {
  console.log(`== ${profile} ${new Date().toISOString().slice(11, 19)}`);
  const proc = Bun.spawn(
    ["bun", "--conditions=react-server", "run", "scripts/apply-estat-larson-devore.ts", "apply", publication, profile, String(from), String(to), path.join(cacheDir, `${profile}.json`)],
    { env: { ...process.env, CONFIRM: "yes" }, stdout: "inherit", stderr: "inherit" },
  );
  const code = await proc.exited;
  if (code !== 0) {
    console.error(`PAROU em ${profile} (código ${code})`);
    process.exit(code);
  }
}
console.log("refeito em", ((performance.now() - t) / 1000).toFixed(1), "s");
process.exit(0);
