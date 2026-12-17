import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/** *Linear Algebra* (Hadley), só imagem reconhecido pelo OCR: a abertura do capítulo 2, a do 7 e as páginas de problemas do fim do capítulo 7 ("7-26." a "7-60."). */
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
    for (const n of ["26", "35", "45", "55", "60"]) {
      expect(byKey.get(`QUESTION:7:${n}`)?.parentKey).toBe("GROUP:7");
    }
  });

  it("cada problema vai à visão com o prompt do livro", () => {
    const problem = byKey.get("QUESTION:7:55")!;
    expect(problem.needsMath).toBe(true);
    expect(problem.metadata["visionPrompt"]).toBe("hadley-item");
  });
});

/** As lacunas da numeração: "9-35." e "29-43." (o capítulo 2 lido errado), "3~33." (hífen virou til) e os problemas lado a lado do capítulo 5. */
const lacunas = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/hadley-lacunas.json"), "utf8")) as Record<string, RawPage[]>;
const found = buildProposal(lacunas["lacunas"]!.map((raw) => buildLines(raw)), captureProfile("book-hadley-linear-algebra-v1")!).items;
const foundBy = new Map(found.map((item) => [item.key, item]));

describe("Hadley: as lacunas da numeração", () => {
  it("o capítulo lido errado pelo OCR entra quando o número é o da sequência", () => {
    expect(foundBy.get("QUESTION:2:35")?.metadata["printed"]).toBe("2-35");
    expect(foundBy.get("QUESTION:2:43")?.metadata["printed"]).toBe("2-43");
    expect(foundBy.get("QUESTION:2:35")?.parentKey).toBe("GROUP:2");
  });

  it("o til no lugar do hífen e o til depois do hífen ainda são o problema", () => {
    expect(foundBy.get("QUESTION:3:33")).toBeDefined();
    expect(foundBy.get("QUESTION:5:25")).toBeDefined();
  });

  it("os problemas lado a lado saem um por vez, na ordem do livro, cada um com o seu texto", () => {
    const keys = found.filter((item) => item.kind === "EXERCISE" && item.key.startsWith("QUESTION:5:")).map((item) => Number(item.number));
    expect(keys).toEqual(Array.from({ length: keys.length }, (_, index) => index + 1));
    expect(keys).toContain(18);
    expect(foundBy.get("QUESTION:5:1")?.text).toContain("32;");
    expect(foundBy.get("QUESTION:5:1")?.text).not.toContain("5-2.");
    expect(foundBy.get("QUESTION:5:2")?.text).toContain("5-2.");
    expect(foundBy.get("QUESTION:5:12")?.text).toContain("5-12.");
    expect(foundBy.get("QUESTION:5:17")?.text).toContain("5-17.");
    expect(foundBy.get("QUESTION:5:18")?.text).toContain("5-18.");
  });

  it("o recorte do problema da direita é a coluna da direita, na altura de verdade", () => {
    const left = foundBy.get("QUESTION:5:11")!.regions[0]!.box;
    const right = foundBy.get("QUESTION:5:12")!.regions[0]!.box;
    expect(right.x).toBeGreaterThan(left.x + left.width * 0.8);
    expect(Math.abs(right.y - left.y)).toBeLessThan(0.02);
  });

  it("o último problema da página desce até a folga do rodapé (o OCR perde a última linha) e os outros ficam como a captura os deu", () => {
    const page = lacunas["lacunas"]!.find((raw) => raw.pageNumber === 193)!;
    const lastLine = Math.max(...buildLines(page).lines.map((line) => line.y1)) / page.height;
    const last = foundBy.get("QUESTION:5:26")!.regions.find((region) => region.pageNumber === 193)!.box;
    expect(last.y + last.height).toBeGreaterThanOrEqual(lastLine - 0.001);
    const middle = foundBy.get("QUESTION:5:22")!.regions[0]!.box;
    const next = foundBy.get("QUESTION:5:23")!.regions[0]!.box;
    expect(middle.y + middle.height).toBeLessThanOrEqual(next.y);
  });
});
