import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { LEGACY_COMPATIBILITY_PROFILE } from "@modules/rendering/domain/latex-profile";

/**
 * O perfil legado **compilando de verdade**.
 *
 * `arrayjob` (o pacote de "arrays" do legado) redefine `\array` — a mesma macro que o LaTeX usa
 * para `array`, `matrix`, `pmatrix`, `cases`… Com ele carregado por cima, toda questão com
 * `\begin{cases}` ou matriz parava em "File ended while scanning use of \array". O perfil agora
 * devolve o `\array` do LaTeX e deixa o do arrayjob só para quem o chama pela sintaxe dele.
 *
 * Pula sem `pdflatex` na máquina (o CI de unidade não o tem; o worker é testado em
 * `services/renderer`).
 */
const hasPdflatex = spawnSync("pdflatex", ["--version"], { encoding: "utf8" }).status === 0;
const work = mkdtempSync(join(tmpdir(), "lbb-legacy-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

let counter = 0;
function compile(body: string): { ok: boolean; firstError: string; text: string } {
  const dir = join(work, `d${counter++}`);
  spawnSync("mkdir", ["-p", dir]);
  const { documentClass, documentClassOptions, preamble } = LEGACY_COMPATIBILITY_PROFILE;
  const options = documentClassOptions.length > 0 ? `[${documentClassOptions.join(",")}]` : "";
  writeFileSync(
    join(dir, "main.tex"),
    [`\\documentclass${options}{${documentClass}}`, ...preamble, "\\begin{document}", body, "\\end{document}", ""].join("\n"),
  );
  const run = spawnSync("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape", "main.tex"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
  });
  const log = run.stdout ?? "";
  const firstError = log.split("\n").find((line) => line.startsWith("!")) ?? "";
  let text = "";
  if (run.status === 0) {
    const txt = spawnSync("pdftotext", ["main.pdf", "-"], { cwd: dir, encoding: "utf8" });
    text = txt.stdout ?? "";
  }
  return { ok: run.status === 0, firstError, text };
}

describe.skipIf(!hasPdflatex)("Legacy Compatibility compila o que o LaTeX sempre compilou", { timeout: 120_000 }, () => {
  it.each([
    ["cases", "$f(x)=\\begin{cases} 1 & x>0\\\\ 0 & x\\le 0\\end{cases}$"],
    ["array", "$\\begin{array}{cc}1&2\\\\3&4\\end{array}$"],
    ["array com posição", "$\\begin{array}[t]{cc}1&2\\\\3&4\\end{array}$"],
    ["array de colunas repetidas", "$\\begin{array}{*{3}{c}}1&2&3\\end{array}$"],
    ["array cujo corpo abre com parêntese", "$\\begin{array}{c}(a+b)\\\\(c)\\end{array}$"],
    ["matrix", "$\\begin{matrix}1&2\\\\3&4\\end{matrix}$"],
    ["pmatrix", "$\\begin{pmatrix}(1)&2\\\\3&4\\end{pmatrix}$"],
    ["bmatrix", "$\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}$"],
    ["vmatrix", "$\\begin{vmatrix}1&2\\\\3&4\\end{vmatrix}$"],
    ["smallmatrix", "$\\left(\\begin{smallmatrix}1&2\\\\3&4\\end{smallmatrix}\\right)$"],
    ["aligned", "$\\begin{aligned}a&=b\\\\c&=d\\end{aligned}$"],
  ])("%s", (_nome, body) => {
    const result = compile(body);
    expect(result.firstError).toBe("");
    expect(result.ok).toBe(true);
  });

  it("o `\\array{n}(m)` do arrayjob continua funcionando pela sintaxe dele", () => {
    const result = compile(
      [
        "\\newarray\\Tabela",
        "\\readarray{Tabela}{um&dois&tres}",
        "[\\Tabela(2)]",
        "\\array{Tabela}(3)={quatro}",
        "[\\array{Tabela}(3)]",
        // E a matriz depois do arrayjob usado no mesmo documento:
        "$\\begin{pmatrix}1&2\\end{pmatrix}$",
      ].join("\n"),
    );
    expect(result.firstError).toBe("");
    expect(result.ok).toBe(true);
    expect(result.text).toContain("[dois]");
    expect(result.text).toContain("[quatro]");
  });
});
