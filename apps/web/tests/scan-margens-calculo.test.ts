import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { MARGIN_TITLE, marginClusters, marginLatex } from "@modules/scan/domain/profiles/digital-margin";

/**
 * A nota da margem lateral entra no corpo, como item `CONTENT` "Nota de margem" ligado à seção, na posição da página.
 * Páginas **reais**: Stewart vol. 1 p. 104 (o destaque "TEC") e Larson tomo I p. 70 (o "COMENTARIO" ao lado do Ejemplo 6).
 */

const stewart = captureProfile("book-stewart-calculo-v1")!;
const larson = captureProfile("book-larson-calculo-v1")!;
const raw = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/tabelas-calculo.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (book: string, profile: typeof stewart): PageModel[] => raw[book]!.map((page) => buildLinesWith(profile.decodeSpanText)(page));

describe("a margem do Stewart", () => {
  const items = stewart.buildItems!(pagesOf("stewart1", stewart));
  const notes = items.filter((item) => item.key.startsWith("MARGIN:"));

  it("o destaque TEC vira uma nota no corpo da seção", () => {
    const tec = notes.find((n) => n.pageNumber === 104)!;
    expect(tec.title).toBe(MARGIN_TITLE);
    expect(tec.kind).toBe("CONTENT");
    expect(tec.parentKey).toBe("SUBSECTION:103:6");
    expect(tec.text).toContain("você pode ver como o processo na Figura");
    expect(tec.latex).toContain("\\textbf{TEC}");
    // Sem a pontuação solta em modo matemático.
    expect(tec.latex).not.toContain("$,$");
  });

  it("a nota não desloca a numeração dos trechos de corpo", () => {
    const keys = items.filter((i) => i.pageNumber === 104).map((i) => i.key);
    expect(keys).toContain("CONTENT:104:12");
    expect(keys).toContain("CONTENT:104:14");
  });
});

describe("a margem do Larson", () => {
  const items = larson.buildItems!(pagesOf("larson1", larson));
  const notes = items.filter((item) => item.key.startsWith("MARGIN:") && item.pageNumber === 70);

  it("o COMENTARIO ao lado do exemplo é uma só nota, fora do texto do exemplo", () => {
    expect(notes).toHaveLength(1);
    expect(notes[0]!.text).toContain("COMENTARIO");
    expect(notes[0]!.text).toContain("Todo valor positivo");
    const example = items.find((i) => i.key === "EXAMPLE:70:6")!;
    expect(example.text).not.toContain("COMENTARIO");
    expect(example.text).toContain("Solución");
  });
});

describe("o agrupamento da margem", () => {
  const span = (text: string, x0: number, baseline: number) => ({ text, x0, x1: x0 + 40, y0: baseline - 8, y1: baseline + 2, baseline }) as never;

  it("une as linhas coladas e separa as notas distantes", () => {
    const clusters = marginClusters([span("a", 40, 100), span("b", 40, 111), span("c", 40, 240)]);
    expect(clusters.map((c) => c.length)).toEqual([2, 1]);
  });

  it("não mistura as duas margens da página", () => {
    expect(marginClusters([span("a", 40, 100), span("b", 450, 100)])).toHaveLength(2);
  });

  it("tira o modo matemático da pontuação", () => {
    expect(marginLatex("$TEC$ Em Visual $2.1$ $,$ veja")).toBe("\\textbf{TEC} Em Visual $2.1$, veja");
  });
});
