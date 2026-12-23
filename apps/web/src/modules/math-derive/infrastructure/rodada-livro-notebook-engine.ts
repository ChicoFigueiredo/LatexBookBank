import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { NotebookEngine } from "../application/generate-chapter-notebook";
import type { ConferenceInput } from "../domain/chapter-notebook";
import type { EngineResult } from "../domain/engine";

/**
 * A porta do notebook pelo programa `rodada_livro --conferir`, ficando com o `.ipynb` que o
 * adaptador da Conferência descarta. O pacote wasm (`conferirCelulas`) devolve os mesmos dois.
 */
export class RodadaLivroNotebookEngine implements NotebookEngine {
  constructor(
    private readonly executable: string,
    private readonly timeoutMs = 10 * 60_000,
  ) {}

  async version(): Promise<string> {
    const info = await stat(this.executable);
    return `rodada_livro@${info.mtime.toISOString()}`;
  }

  async run(input: ConferenceInput): Promise<{ results: EngineResult[]; ipynb: string }> {
    const dir = await mkdtemp(join(tmpdir(), "lbb-notebook-"));
    try {
      const entrada = join(dir, "entrada.json");
      const saida = join(dir, "saida.ipynb");
      await writeFile(entrada, JSON.stringify(input), "utf8");
      const { stdout } = await promisify(execFile)(this.executable, ["--conferir", entrada, saida], {
        timeout: this.timeoutMs,
        maxBuffer: 256 * 1024 * 1024,
      });
      const results = stdout
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as EngineResult);
      return { results, ipynb: await readFile(saida, "utf8") };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
