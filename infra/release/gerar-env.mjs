// Gera o `.env.production.local` da release a partir do `.env.local` (e do `.env`) do app
// de DADOS, trocando todo caminho RELATIVO por um ABSOLUTO dentro dessa pasta.
//
// Por quê: o dev lê "file:./data/latexbookbank.db" e "./data/storage" relativos ao cwd
// (apps/web do repositório). A release roda de outra pasta; com o caminho relativo ela
// abriria um banco vazio e um storage vazio — em silêncio. Com absoluto, os dois processos
// (dev e release) enxergam exatamente os mesmos arquivos.
//
// Uso: node gerar-env.mjs <pasta-de-dados> <arquivo-de-saida>
// Nunca imprime valores de variáveis: só NOMES e os dois caminhos de dados (banco, storage).
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [dados, saida] = process.argv.slice(2);
if (!dados || !saida) {
  console.error("uso: node gerar-env.mjs <pasta-de-dados> <arquivo-de-saida>");
  process.exit(2);
}

const LINHA = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** Chave -> valor sem aspas. Linha comentada não conta; a última ocorrência vale (como no Next). */
function ler(arquivo) {
  const valores = new Map();
  if (!existsSync(arquivo)) return valores;
  for (const linha of readFileSync(arquivo, "utf8").split("\n")) {
    const m = LINHA.exec(linha);
    if (!m) continue;
    let valor = m[2].trim();
    const aspas = /^(["'])(.*)\1/.exec(valor);
    valor = aspas ? aspas[2] : valor.replace(/\s+#.*$/, "");
    valores.set(m[1], valor);
  }
  return valores;
}

// Mesma precedência do Next fora do dev: .env.local vale mais que .env.
const todos = new Map([...ler(path.join(dados, ".env")), ...ler(path.join(dados, ".env.local"))]);

if (!todos.get("DATABASE_URL")) {
  console.error("DATABASE_URL não está no .env.local nem no .env de " + dados);
  process.exit(1);
}
// O app cai em "./data/storage" (relativo ao cwd!) quando STORAGE_ROOT falta: fixa aqui.
if (!todos.get("STORAGE_ROOT")) todos.set("STORAGE_ROOT", "./data/storage");

// Variáveis cujo valor é caminho de arquivo/pasta, mesmo sem "./" na frente.
const NOME_DE_CAMINHO = /(_ROOT|_DIR|_PATH|_FILE|_DESTINATION|CORPUS)$/;
const ESQUEMA = /^[a-z][a-z0-9+.-]*:\/\//i; // http://, postgres://… — não é caminho

function absoluto(chave, valor) {
  if (valor === "") return valor;
  // file:./x e file:x (SQLite). file:/abs e file:///abs já são absolutos.
  const arquivo = /^file:(?!\/)(.*)$/.exec(valor);
  if (arquivo) return "file:" + path.resolve(dados, arquivo[1]);
  if (ESQUEMA.test(valor) || valor.startsWith("file:")) return valor;
  if (path.isAbsolute(valor)) return valor;
  if (valor.startsWith("./") || valor.startsWith("../") || NOME_DE_CAMINHO.test(chave)) {
    return path.resolve(dados, valor);
  }
  return valor;
}

const reescritas = [];
const linhas = [
  "# GERADO por infra/release/publicar.sh — não edite; é refeito a cada release.",
  `# Origem: .env.local (e .env) de ${dados}. Caminhos relativos viraram absolutos nessa pasta.`,
];
for (const [chave, valor] of todos) {
  const novo = absoluto(chave, valor);
  todos.set(chave, novo);
  if (novo !== valor) reescritas.push(chave);
  linhas.push(`${chave}="${novo.replace(/(["\\])/g, "\\$1")}"`);
}

writeFileSync(saida, linhas.join("\n") + "\n", { mode: 0o600 });
chmodSync(saida, 0o600);

// Conferência: o banco e o storage apontados existem de verdade.
const banco = /^file:(.*)$/.exec(todos.get("DATABASE_URL"));
if (banco && !existsSync(banco[1])) {
  console.error("ERRO: o banco apontado não existe: " + banco[1]);
  process.exit(1);
}
const storage = todos.get("STORAGE_ROOT");
if (!existsSync(storage)) {
  console.error("ERRO: o storage apontado não existe: " + storage);
  process.exit(1);
}
console.log(`env da release: ${todos.size} variáveis; caminhos reescritos como absolutos: ${reescritas.join(", ") || "(nenhum)"}`);
console.log(`  banco   -> ${banco ? banco[1] : "(não é um arquivo)"}`);
console.log(`  storage -> ${storage}`);
