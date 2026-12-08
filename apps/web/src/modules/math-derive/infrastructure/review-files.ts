import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { parseReview, refusalsFrom, snapshotOf, type ReviewLot, type ReviewRefusals, type ReviewVerdict } from "../application/review";
import type { MathCell } from "../domain/cell";

/** `<dir>/lote-NN/pares.json`: o que o revisor lê. */
export async function writeReviewLots(dir: string, lots: readonly ReviewLot[]): Promise<void> {
  for (const lot of lots) {
    const folder = join(dir, lot.name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "pares.json"), JSON.stringify(lot.pairs, null, 1), "utf8");
  }
}

export interface LoadedReview {
  readonly refusals: ReviewRefusals;
  readonly lots: number;
  readonly reviewedItems: number;
  readonly reprovedItems: number;
  /** Lotes sem `revisao.json` (ainda não revisados) e leituras que falharam. */
  readonly problems: readonly string[];
}

/** Lê os `revisao.json` dos lotes e, do `pares.json` ao lado, a foto das células que o revisor viu. */
export async function readReviewLots(dir: string): Promise<LoadedReview> {
  const names = (await readdir(dir)).filter((name) => /^lote-\d+$/.test(name)).sort();
  const verdicts: ReviewVerdict[] = [];
  const snapshots = new Map<string, string>();
  const problems: string[] = [];
  let lots = 0;
  for (const name of names) {
    const folder = join(dir, name);
    let text: string;
    try {
      text = await readFile(join(folder, "revisao.json"), "utf8");
    } catch {
      problems.push(`${name}: sem revisao.json`);
      continue;
    }
    lots += 1;
    const parsed = parseReview(text);
    verdicts.push(...parsed.verdicts);
    problems.push(...parsed.problems.map((p) => `${name}: ${p}`));
    try {
      const pairs = JSON.parse(await readFile(join(folder, "pares.json"), "utf8")) as {
        item: { id: string };
        celulas: ({ indice: number } & MathCell)[];
      }[];
      for (const pair of pairs) {
        snapshots.set(pair.item.id, snapshotOf(pair.celulas.map(({ indice: _indice, ...cell }) => cell as MathCell)));
      }
    } catch {
      problems.push(`${name}: sem pares.json legível (a recusa vale sem conferir se a transcrição mudou)`);
    }
  }
  return {
    refusals: refusalsFrom(verdicts, snapshots),
    lots,
    reviewedItems: verdicts.length,
    reprovedItems: verdicts.filter((v) => !v.ok).length,
    problems,
  };
}
