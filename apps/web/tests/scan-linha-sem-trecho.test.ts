import { describe, expect, it } from "vitest";

import { buildLines, type RawPage, type RawSpan } from "@modules/scan/domain/page";
import { rankProfiles } from "@modules/scan/domain/profiles";
import { lineOf } from "@modules/scan/domain/profiles/alglin-layout";
import { composePage } from "@modules/scan/domain/profiles/book-edo-reginaldo-v1";

/**
 * A linha que perde todos os trechos na composição não derruba a varredura.
 *
 * Em 2026-12-10 duas capturas (Resolução do Halliday vol. 3 e Solutions do Young) caíram no fim, com `first.fontName` de
 * `undefined`: `profileMismatchWarning` pontua a amostra com TODOS os perfis, e o do Reginaldo recompõe as linhas — uma linha
 * só de acento solto ficava sem trecho, e `lineOf` lia o primeiro trecho de uma lista vazia.
 */

const span = (text: string, x0: number, baseline: number): RawSpan => ({
  text,
  x0,
  x1: x0 + 6 * Math.max(1, text.length),
  baseline,
  size: 10,
  fontName: "g_d0_f1",
  endsLine: true,
});

const page = (spans: readonly RawSpan[]): RawPage => ({ pageNumber: 1, width: 600, height: 800, spans, graphics: [] });

describe("linha sem trecho depois da composição", () => {
  const raw = page([span("Capítulo normal de texto", 72, 100), span("´", 72, 140), span("outra linha com texto", 72, 180)]);

  it("a composição do Reginaldo descarta a linha que só tinha o acento solto", () => {
    const composed = composePage(buildLines(raw));
    expect(composed.lines.map((line) => line.text.trim())).toEqual(["Capítulo normal de texto", "outra linha com texto"]);
  });

  it("a pontuação de todos os perfis sobre essa página não lança", () => {
    expect(() => rankProfiles([buildLines(raw)])).not.toThrow();
  });

  it("lineOf sem trechos devolve linha vazia, não exceção", () => {
    const base = buildLines(page([span("texto", 72, 100)])).lines[0]!;
    const empty = lineOf(base, [], "p1-l0.0");
    expect(empty.text).toBe("");
    expect(empty.spans).toEqual([]);
  });
});
