/**
 * Refaz o Larson, Fundamentos de Álgebra Lineal, no banco: apaga SÓ o que a aprovação gerou na publicação (execuções, nós, âncoras,
 * questões) e roda `apply-alglin-schaum-larson.ts --livro larson --etapa tudo` de novo, com a leitura da visão vinda do cache (sem
 * IA). A publicação, o PDF fonte e a capa ficam.
 *
 *   REFAZER=yes DATABASE_URL=file:<banco> STORAGE_ROOT=<storage> CALIBRE_LIBRARY_ROOT=/mnt/e/Livros \
 *     bun --conditions=react-server run scripts/refazer-larson-alglin.ts [--cache <pasta>] [--so-apagar]
 *
 * Com o app PARADO e o banco com backup. Sem `REFAZER=yes` só conta o que apagaria. Num banco que não é cópia (nome sem "copia"),
 * o apply roda com `--aplicar`. As correções da revisão voltam depois, pela chave, com
 * `/mnt/bak/LatexBookBank/ferramentas-sessao/revisao/aplica-correcoes.py`.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";

const url = process.env["DATABASE_URL"] ?? "";
if (!url.startsWith("file:")) throw new Error("DATABASE_URL (file:<banco>) é obrigatória");
const dbPath = url.replace(/^file:/, "").split("?")[0]!;
if (!existsSync(dbPath)) throw new Error(`banco não existe: ${dbPath}`);
const argv = process.argv.slice(2);
const cacheAt = argv.indexOf("--cache");
const cacheDir = cacheAt >= 0 ? argv[cacheAt + 1]! : "/mnt/bak/LatexBookBank/ensaios/alglin-schaum-larson-cache";
if (!existsSync(cacheDir)) throw new Error(`falta a pasta do cache: ${cacheDir}`);

const LARSON = "199b977a-9d74-4404-a225-f8c621fbcbc0";
const isCopy = path.basename(dbPath).toLowerCase().includes("copia");

const db = new Database(dbPath);
db.exec("PRAGMA busy_timeout = 120000; PRAGMA foreign_keys = ON;");
const count = (sql: string): number => (db.query(sql).get(LARSON) as { n: number }).n;
const row = db.query("SELECT title FROM publications WHERE id = ?").get(LARSON) as { title: string } | null;
if (!row) throw new Error(`a publicação ${LARSON} não existe neste banco`);
console.log("publicação mantida:", LARSON, "-", row.title);
console.log("banco:", dbPath);

const doomed = {
  runs: count("SELECT count(*) n FROM scan_runs WHERE publicationId = ?"),
  nodes: count("SELECT count(*) n FROM document_nodes WHERE publicationId = ?"),
  anchors: count("SELECT count(*) n FROM source_anchors WHERE publicationId = ?"),
  questions: count("SELECT count(DISTINCT questionId) n FROM document_nodes WHERE publicationId = ? AND questionId IS NOT NULL"),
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
  db.query("CREATE TEMP TABLE refazer_q AS SELECT DISTINCT questionId id FROM document_nodes WHERE publicationId = ? AND questionId IS NOT NULL").run(LARSON);
  db.query("CREATE TEMP TABLE refazer_n AS SELECT id FROM document_nodes WHERE publicationId = ?").run(LARSON);
  const shared = (db.query("SELECT count(*) n FROM document_nodes WHERE publicationId <> ? AND questionId IN (SELECT id FROM refazer_q)").get(LARSON) as { n: number }).n;
  if (shared > 0) throw new Error(`${shared} nós de outros livros usam essas questões: nada apagado`);
  db.exec("DELETE FROM revisions WHERE (entityType = 'QUESTION' AND entityId IN (SELECT id FROM refazer_q)) OR (entityType = 'DOCUMENT_NODE' AND entityId IN (SELECT id FROM refazer_n))");
  db.query("DELETE FROM scan_runs WHERE publicationId = ?").run(LARSON); // leva as páginas e os itens (CASCADE)
  db.query("DELETE FROM document_nodes WHERE publicationId = ?").run(LARSON); // leva as âncoras do nó (CASCADE)
  db.exec("DELETE FROM questions WHERE id IN (SELECT id FROM refazer_q)"); // leva opções, tags e render jobs (CASCADE)
  db.query("DELETE FROM source_anchors WHERE publicationId = ?").run(LARSON);
  db.exec("DROP TABLE temp.refazer_q; DROP TABLE temp.refazer_n");
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
console.log("apagado em", ((performance.now() - t) / 1000).toFixed(1), "s");
console.log(
  "sobrou na publicação:",
  JSON.stringify({
    runs: count("SELECT count(*) n FROM scan_runs WHERE publicationId = ?"),
    nodes: count("SELECT count(*) n FROM document_nodes WHERE publicationId = ?"),
    anchors: count("SELECT count(*) n FROM source_anchors WHERE publicationId = ?"),
    assets: count("SELECT count(*) n FROM assets WHERE publicationId = ?"),
  }),
  "(assets = PDF, capa e os recortes de figura)",
);
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
if (argv.includes("--so-apagar")) process.exit(0);

// Refazer: a captura e a aprovação do livro e das respostas, lendo só do cache (sem `--ia`).
t = performance.now();
console.log(`== apply-alglin-schaum-larson ${new Date().toISOString().slice(11, 19)}`);
const proc = Bun.spawn(
  ["bun", "--conditions=react-server", "run", "scripts/apply-alglin-schaum-larson.ts", "--livro", "larson", "--etapa", "tudo", "--cache", cacheDir, ...(isCopy ? [] : ["--aplicar"])],
  { env: { ...process.env }, stdout: "inherit", stderr: "inherit" },
);
const code = await proc.exited;
if (code !== 0) {
  console.error(`PAROU (código ${code})`);
  process.exit(code);
}
console.log("refeito em", ((performance.now() - t) / 1000).toFixed(1), "s");
process.exit(0);
