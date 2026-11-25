import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import type { ArbitrationCache } from "@modules/recognition/application/arbitrate-structure";
import type { Arbitration } from "@modules/questions/domain/subquestion-arbitration";
import { parseArbitration } from "@modules/questions/domain/subquestion-arbitration";

/**
 * O cache das respostas do árbitro num arquivo JSON: `{ "<questionId>:<hash do enunciado>": {...} }`.
 * Gravado por inteiro e renomeado por cima, para uma interrupção no meio não deixar meio arquivo.
 */
export class JsonArbitrationCache implements ArbitrationCache {
  private readonly entries = new Map<string, Arbitration>();

  constructor(private readonly file: string) {
    if (!existsSync(file)) return;
    const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    for (const [key, value] of Object.entries(stored)) {
      const parsed = parseArbitration(value);
      if (parsed !== null) this.entries.set(key, parsed);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): Arbitration | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: Arbitration): void {
    this.entries.set(key, value);
  }

  async save(): Promise<void> {
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.entries), null, 1));
    renameSync(temporary, this.file);
  }
}
