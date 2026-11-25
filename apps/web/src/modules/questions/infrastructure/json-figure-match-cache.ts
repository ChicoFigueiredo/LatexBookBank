import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import type { FigureMatchCache } from "@modules/questions/application/match-subquestion-figures";
import type { FigurePair, FigurePairing } from "@modules/questions/domain/subquestion-figure-pairing";

/**
 * O cache dos emparelhamentos num arquivo JSON: `{ "<questionId>:<parte>:<hash do texto>": {...} }`.
 * Gravado por inteiro e renomeado por cima, como o do árbitro de estrutura: uma interrupção no meio
 * não deixa meio arquivo.
 */
export class JsonFigureMatchCache implements FigureMatchCache {
  private readonly entries = new Map<string, FigurePairing>();

  constructor(private readonly file: string) {
    if (!existsSync(file)) return;
    const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    for (const [key, value] of Object.entries(stored)) {
      const parsed = readEntry(value);
      if (parsed !== null) this.entries.set(key, parsed);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): FigurePairing | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: FigurePairing): void {
    this.entries.set(key, value);
  }

  async save(): Promise<void> {
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.entries), null, 1));
    renameSync(temporary, this.file);
  }
}

function readEntry(value: unknown): FigurePairing | null {
  if (typeof value !== "object" || value === null) return null;
  const { pairs, confidence } = value as { pairs?: unknown; confidence?: unknown };
  if (!Array.isArray(pairs) || typeof confidence !== "number") return null;
  const read: FigurePair[] = [];
  for (const pair of pairs) {
    const { letter, figure } = (pair ?? {}) as { letter?: unknown; figure?: unknown };
    if (typeof letter !== "string" || typeof figure !== "number") return null;
    read.push({ letter, figure });
  }
  return { pairs: read, confidence };
}
