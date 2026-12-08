import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * **A chave do Acervo de Células existe só no servidor e nunca chega ao browser.**
 *
 * O mesmo desenho de `ai-key-boundary.test.ts`: um segredo vaza por _alcance_, e o que se afirma aqui é
 * que nenhum caminho de import, a partir de um `"use client"`, chega ao cliente HTTP do acervo, ao
 * leitor da chave ou ao ambiente; que a chave só é lida do `process.env` em `env.ts`; e que nada
 * leva o prefixo público que o bundler embute no JavaScript do browser.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const srcDir = path.join(root, "src");
const appDir = path.join(root, "app");

const ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["@modules/", path.join(srcDir, "modules/")],
  ["@shared/", path.join(srcDir, "shared/")],
  ["@infrastructure/", path.join(srcDir, "infrastructure/")],
  ["@design-system/", path.join(srcDir, "design-system/")],
  ["@/", `${srcDir}/`],
];
const EXTENSIONS = [".ts", ".tsx"];

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(full);
      } else if (EXTENSIONS.includes(path.extname(entry.name))) {
        found.push(full);
      }
    }
  };
  await walk(dir);
  return found;
}

const IMPORT =
  /(?:^|\n)\s*(?:import|export)[\s\S]{0,400}?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;

const importsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(IMPORT)].flatMap((m) => (m[1] ?? m[2] ? [(m[1] ?? m[2]) as string] : []));

function resolve(specifier: string, from: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) base = path.resolve(path.dirname(from), specifier);
  else {
    for (const [prefix, target] of ALIASES) {
      if (specifier.startsWith(prefix)) {
        base = path.join(target, specifier.slice(prefix.length));
        break;
      }
    }
  }
  if (base === null) return null;
  for (const candidate of [
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => path.join(base as string, `index${ext}`)),
    base,
  ]) {
    try {
      readFileSync(candidate, "utf8");
      return candidate;
    } catch {
      // próximo candidato
    }
  }
  return null;
}

function reachable(entry: string): Map<string, string[]> {
  const trail = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const specifier of importsOf(current)) {
      const resolved = resolve(specifier, current);
      if (resolved === null || trail.has(resolved)) continue;
      trail.set(resolved, [...(trail.get(current) as string[]), resolved]);
      queue.push(resolved);
    }
  }
  return trail;
}

const relative = (file: string) => path.relative(root, file).replaceAll(path.sep, "/");

const ACERVO_DIR = path.join(srcDir, "modules/math-derive/infrastructure");
const SERVER_ONLY = [
  path.join(ACERVO_DIR, "acervo-http-client.ts"),
  path.join(ACERVO_DIR, "acervo-config.ts"),
  path.join(ACERVO_DIR, "prisma-acervo-store.ts"),
];
const ENV = path.join(srcDir, "shared/config/env.ts");

describe("a chave do acervo não chega ao browser", () => {
  it("o cliente, o leitor da chave e a fila se marcam como `server-only`", () => {
    for (const file of SERVER_ONLY) {
      expect(readFileSync(file, "utf8").split("\n")[0], relative(file)).toBe('import "server-only";');
    }
  });

  it("nenhum Client Component alcança o cliente do acervo, o leitor da chave ou o ambiente", async () => {
    const clientFiles = [...(await sourceFiles(srcDir)), ...(await sourceFiles(appDir))].filter((file) =>
      /^["']use client["']/.test(readFileSync(file, "utf8").trimStart()),
    );
    // Se este número virar zero, o teste passa sem testar nada.
    expect(clientFiles.length).toBeGreaterThan(5);

    const leaks: string[] = [];
    for (const file of clientFiles) {
      const graph = reachable(file);
      for (const forbidden of [...SERVER_ONLY, ENV]) {
        const trail = graph.get(forbidden);
        if (trail) leaks.push(trail.map(relative).join("\n  → "));
      }
    }
    expect(leaks.join("\n\n")).toBe("");
  });

  it("`MATH_ACERVO_KEY` é lida do `process.env` num lugar só, e nunca com prefixo público", async () => {
    const readers: string[] = [];
    const mentions: string[] = [];
    for (const file of [...(await sourceFiles(srcDir)), ...(await sourceFiles(appDir))]) {
      const code = readFileSync(file, "utf8");
      expect(code).not.toMatch(/NEXT_PUBLIC_MATH_ACERVO/);
      if (!code.includes("MATH_ACERVO_KEY")) continue;
      mentions.push(relative(file));
      if (code.includes("process.env")) readers.push(relative(file));
    }
    expect(readers).toEqual(["src/shared/config/env.ts"]);
    expect([...mentions].sort()).toEqual([
      // A mensagem de "sem chave" diz qual variável definir.
      "src/modules/math-derive/infrastructure/acervo-config.ts",
      "src/shared/config/env.ts",
    ]);
  });

  it("nada dos módulos do acervo escreve a chave em log, console ou exceção", async () => {
    for (const file of SERVER_ONLY) {
      const code = readFileSync(file, "utf8");
      // O campo é privado (`#apiKey`) e só entra no cabeçalho `Authorization`.
      const uses = [...code.matchAll(/.*(?:apiKey|#apiKey|mathAcervoKey).*/g)].map((m) => m[0]);
      const bad = uses.filter((line) => /console\.|throw new Error\(`[^`]*\$\{[^}]*(?:apiKey|Key)/.test(line));
      expect(bad, relative(file)).toEqual([]);
    }
  });
});
