import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EngineCell, EngineLine, MathEngine } from "../domain/engine";

/**
 * O motor pelo programa `rodada_livro` do Math Derive (`target/release/examples/rodada_livro`, na
 * `main` do repositório dele). Recebe a entrada no formato 4.2 e escreve uma linha JSON por célula de
 * cálculo na saída padrão. É só leitura: o LBB não altera o repositório do Math Derive.
 *
 * Enquanto o pacote `@chicofigueiredo/math-derive-wasm` não sai (épico #101 do Math Derive), é este
 * o adaptador; quando ele exportar `conferirCelulas` (#93), outro adaptador entra no lugar.
 */
export class RodadaLivroEngine implements MathEngine {
  constructor(
    private readonly executable: string,
    private readonly timeoutMs = 10 * 60_000,
  ) {}

  async version(): Promise<string> {
    const info = await stat(this.executable);
    return `rodada_livro@${info.mtime.toISOString()}`;
  }

  async run(title: string, cells: readonly EngineCell[]): Promise<ReadonlyMap<string, EngineLine>> {
    if (cells.length === 0) return new Map();
    const dir = await mkdtemp(join(tmpdir(), "lbb-rodada-"));
    try {
      const input = join(dir, "entrada.json");
      await writeFile(
        input,
        JSON.stringify({
          formato: 1,
          titulo: title,
          celulas: cells.map((c) => ({ tipo: "calculo", fonte: c.fonte, chave: c.chave })),
        }),
        "utf8",
      );
      const stdout = await this.exec([input, join(dir, "saida.ipynb")]);
      const lines = new Map<string, EngineLine>();
      for (const raw of stdout.split("\n")) {
        if (!raw.trim()) continue;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const chave = String(parsed["chave"]);
        lines.set(chave, {
          chave,
          fonte: String(parsed["fonte"] ?? ""),
          estado: String(parsed["estado"] ?? ""),
          natural: String(parsed["natural"] ?? ""),
          latex: String(parsed["latex"] ?? ""),
          selo: parsed["selo"] === "V" || parsed["selo"] === "F" ? parsed["selo"] : null,
          erro: parsed["erro"] === true,
          notas: Array.isArray(parsed["notas"]) ? parsed["notas"].map(String) : [],
        });
      }
      return lines;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private exec(args: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, [...args], { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`rodada_livro passou de ${this.timeoutMs / 1000} s e foi encerrado`));
      }, this.timeoutMs);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout);
        else reject(new Error(`rodada_livro saiu com código ${code}: ${stderr.slice(-500)}`));
      });
    });
  }
}
