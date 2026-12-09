import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConferCell, EngineProfile, EngineResult, EngineSession, MathEngine } from "../domain/engine";

/**
 * O motor pelo programa `rodada_livro --conferir` do Math Derive
 * (`target/release/examples/rodada_livro`, na `main` do repositório dele). Recebe a entrada da
 * Conferência (formato 4.2.1) e escreve uma linha JSON por célula, já com o veredito (formato 4.3).
 * É só leitura: o LBB não altera o repositório do Math Derive.
 *
 * É a mesma função que o pacote `@chicofigueiredo/math-derive-wasm` exporta como `conferirCelulas`
 * (#96 do Math Derive); quando ele sair, outro adaptador da porta `MathEngine` entra no lugar.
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

  async confer(
    title: string,
    profile: EngineProfile,
    cells: readonly ConferCell[],
    session: EngineSession = {},
  ): Promise<ReadonlyMap<string, EngineResult>> {
    if (cells.length === 0) return new Map();
    const dir = await mkdtemp(join(tmpdir(), "lbb-rodada-"));
    try {
      const input = join(dir, "entrada.json");
      // `area` só entra quando a publicação a tem: sem ela o motor usa a política padrão dele.
      const body = {
        formato: 1,
        titulo: title,
        perfil: profile,
        ...(session.area !== undefined ? { area: session.area } : {}),
        celulas: cells,
      };
      await writeFile(input, JSON.stringify(body), "utf8");
      const stdout = await this.exec(["--conferir", input, join(dir, "saida.ipynb")]);
      const results = new Map<string, EngineResult>();
      for (const raw of stdout.split("\n")) {
        if (!raw.trim()) continue;
        const result = JSON.parse(raw) as EngineResult;
        results.set(result.chave, result);
      }
      return results;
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
