import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/** *Linear Algebra* (Hadley), só imagem reconhecido pelo OCR: a abertura do capítulo 2, a do 7 e as páginas de problemas do fim do capítulo 7 ("7-26." a "7-67."). */
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/hadley.json"), "utf8")) as Record<string, RawPage[]>;
const items = buildProposal(fixture["principal"]!.map((raw) => buildLines(raw)), captureProfile("book-hadley-linear-algebra-v1")!).items;
const byKey = new Map(items.map((item) => [item.key, item]));

describe("Hadley: o livro", () => {
  it("o capítulo é CHAPTER n no alto, com o título em maiúsculas", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("VECTORS");
    expect(byKey.get("CHAPTER:7")?.kind).toBe("CHAPTER");
  });

  it("o problema é capítulo-número e corre pelo capítulo todo, num grupo que nasce no primeiro problema", () => {
    expect(byKey.get("GROUP:7")?.parentKey).toBe("CHAPTER:7");
    for (const n of ["26", "35", "45", "55", "61", "67"]) {
      expect(byKey.get(`QUESTION:7:${n}`)?.parentKey).toBe("GROUP:7");
    }
  });

  it("cada problema vai à visão com o prompt do livro", () => {
    const problem = byKey.get("QUESTION:7:55")!;
    expect(problem.needsMath).toBe(true);
    expect(problem.metadata["visionPrompt"]).toBe("hadley-item");
  });
});
