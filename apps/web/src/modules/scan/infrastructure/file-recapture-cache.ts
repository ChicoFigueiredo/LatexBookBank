import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RecaptureCache } from "../application/recapture-boxes";
import type { GroupReading } from "../domain/recapture/group-reading";

/**
 * O cache da recaptura em arquivos: um JSON por grupo (`g<exercício>.json`), regravado a cada pedaço lido.
 * A escrita é por arquivo temporário e `rename`: uma queda no meio não deixa o JSON pela metade.
 */
export class FileRecaptureCache implements RecaptureCache {
  constructor(private readonly directory: string) {}

  private fileOf(label: string): string {
    if (!/^\d{1,4}$/.test(label)) throw new Error(`rótulo de exercício inválido: ${label}`);
    return path.join(this.directory, `g${label}.json`);
  }

  async load(label: string): Promise<GroupReading | null> {
    try {
      return JSON.parse(await readFile(this.fileOf(label), "utf8")) as GroupReading;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Os exercícios que têm arquivo no cache, em ordem. */
  async labels(): Promise<string[]> {
    try {
      return (await readdir(this.directory))
        .flatMap((name) => /^g(\d{1,4})\.json$/.exec(name)?.[1] ?? [])
        .sort((a, b) => Number(a) - Number(b));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async save(reading: GroupReading): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const file = this.fileOf(reading.label);
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(reading, null, 1), "utf8");
    await rename(temporary, file);
  }
}
