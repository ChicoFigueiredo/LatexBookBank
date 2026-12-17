import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { answerProblem, CLAUDE_MODEL, fillFaults } from "@modules/scan/infrastructure/vision-cache-faults";

const keyOf = (image: Uint8Array, mode: string, prompt: string | null) =>
  createHash("sha256").update(image).update(`|${mode}|${prompt ?? ""}`).digest("hex");

function fault(dir: string, mode: string, prompt: string | null, bytes: number[]) {
  const image = Uint8Array.from(bytes);
  const key = keyOf(image, mode, prompt);
  writeFileSync(path.join(dir, `${key}.png`), image);
  writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ key, mode, promptDoPerfil: prompt, bytes: image.length, image: `${key}.png` }));
  return key;
}

describe("preencher o cache da visão com leituras de fora do Hub", () => {
  it("grava a resposta no formato e na chave que o cache do script lê, e deixa o resto", () => {
    const faults = mkdtempSync(path.join(tmpdir(), "faltas-"));
    const cache = mkdtempSync(path.join(tmpdir(), "cache-"));
    const answered = fault(faults, "mixed", "Leia o item.", [1, 2, 3]);
    const unanswered = fault(faults, "mixed", null, [4, 5]);
    const rejected = fault(faults, "mixed", null, [6]);
    const already = fault(faults, "display", null, [7]);
    writeFileSync(path.join(faults, `${answered}.txt`), "```latex\n$$x^2 + \\fbox{?}$$\n```\n");
    writeFileSync(path.join(faults, `${rejected}.txt`), "tem $ solto");
    writeFileSync(path.join(faults, `${already}.txt`), "ignorada");
    writeFileSync(path.join(cache, `${already}.json`), JSON.stringify({ result: { latex: "do hub" } }));

    const report = fillFaults(faults, cache, () => new Date("2026-12-17T00:00:00Z"));

    expect(report.filled).toEqual([answered]);
    expect(report.unanswered).toEqual([unanswered]);
    expect(report.existing).toEqual([already]);
    expect(report.rejected.map((item) => item.key)).toEqual([rejected]);
    const stored = JSON.parse(readFileSync(path.join(cache, `${answered}.json`), "utf8"));
    expect(stored.key).toBe(answered);
    expect(stored.prompt).toBe("Leia o item.");
    expect(stored.result.latex).toBe("x^2 + \\fbox{?}");
    expect(stored.result.model).toBe(CLAUDE_MODEL);
    expect(JSON.parse(readFileSync(path.join(cache, `${already}.json`), "utf8")).result.latex).toBe("do hub");
    expect(existsSync(path.join(cache, `${rejected}.json`))).toBe(false);
  });

  it("recusa resposta vazia, com cerca ou com chaves e cifrões sem par", () => {
    expect(answerProblem("")).toBe("resposta vazia");
    expect(answerProblem("\\frac{1}{2")).toBe("chaves desbalanceadas");
    expect(answerProblem("a $b")).toBe("`$` sem par");
    expect(answerProblem("custa \\$5 e $x$")).toBeNull();
  });
});
