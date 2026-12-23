import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * O clone do math-derive que é só do LBB: nele se monta a branch do PR. Nada aqui faz push nem abre
 * PR; quem tiver o token envia depois.
 */

const REPOSITORY = "https://github.com/ChicoFigueiredo/math-derive.git";
const run = promisify(execFile);
const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);

export const readIfExists = async (file: string): Promise<string | null> =>
  (await exists(file)) ? readFile(file, "utf8") : null;

export async function writeFiles(root: string, files: ReadonlyMap<string, string>): Promise<void> {
  for (const [relative, content] of files) {
    const target = path.join(root, relative);
    if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error(`caminho fora do destino: ${relative}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

export class MathDeriveClone {
  constructor(readonly dir: string) {}

  private async git(...args: string[]): Promise<string> {
    return (await run("git", ["-C", this.dir, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
  }

  /** Clona na primeira vez; depois só busca a `main`. Recusa um clone com mudança pendente. */
  async prepare(): Promise<void> {
    if (!(await exists(path.join(this.dir, ".git")))) await run("git", ["clone", "-q", REPOSITORY, this.dir]);
    if (await this.git("status", "--porcelain", "--untracked-files=no")) {
      throw new Error(`O clone ${this.dir} tem mudança pendente; resolva antes`);
    }
    await this.git("fetch", "-q", "origin", "main");
  }

  /** Um arquivo como está na `origin/main`. */
  async readMain(relative: string): Promise<string | null> {
    try {
      return (await run("git", ["-C", this.dir, "show", `origin/main:${relative}`], { maxBuffer: 256 * 1024 * 1024 }))
        .stdout;
    } catch {
      return null;
    }
  }

  /** A branch do capítulo, a partir da `main`, com os arquivos num commit local. */
  async commitBranch(branch: string, files: ReadonlyMap<string, string>, message: string): Promise<string> {
    await this.git("switch", "-q", "-C", branch, "origin/main");
    await writeFiles(this.dir, files);
    await this.git("add", "--", ...files.keys());
    await this.git("commit", "-q", "-m", message);
    return this.git("show", "--stat=120", "--format=%h %s", "HEAD");
  }

  /**
   * A validação leve do próprio Math Derive para a rodada: o `casos.py` lê os quatro arquivos e a
   * publicação. Roda numa cópia descartável, porque ele grava os Casos de Prova.
   */
  async validateRun(runDir: string, files: ReadonlyMap<string, string>): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), "lbb-casos-"));
    try {
      await writeFiles(root, files);
      await cp(path.join(this.dir, "livros/publicacoes.json"), path.join(root, "livros/publicacoes.json"), {
        force: false,
        errorOnExist: false,
      });
      const script = path.join(this.dir, "scripts/livros/casos.py");
      const { stdout } = await run("python3", ["-I", script, path.join(root, runDir), "--raiz", root]);
      return stdout.trim();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}
