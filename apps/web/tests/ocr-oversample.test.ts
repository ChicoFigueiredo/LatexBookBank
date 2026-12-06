import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OcrmypdfEngine } from "@modules/ocr/infrastructure/ocrmypdf-engine";
import { OCR_PYTHON_SCRIPT } from "@modules/ocr/infrastructure/ocr-python-script";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const run = promisify(execFile);

/**
 * A ampliação que o `prep` pede ao `ocrmypdf` (`--oversample`).
 *
 * O caso que a motivou é a *Geometría* do Baldor: o PDF declara 600 dpi numa página de 109 x 161 pt
 * (com `UserUnit`), e a imagem tem só 908 x 1339 pixels. Com o piso fixo de 150 o `ocrmypdf` não
 * ampliava nada e o tesseract lia um terço do texto. O piso agora sai do lado maior da página, e a
 * página grande em pontos (a *Aritmética*, 1789 pt) continua em 150.
 *
 * E não é um piso só para o livro: a capa da *Geometría* tem 900 x 1334 pt, e a 1619 dpi viraria
 * 600 milhões de pixels (o Pillow recusa). Páginas de ampliação parecida vão num grupo, e o
 * `ocrmypdf` roda uma vez por grupo.
 */

/** Páginas em branco: cada argumento depois da saída é "largura,altura,dpi". */
const MAKE_PDF = `
import sys
from PIL import Image

out, specs = sys.argv[1], [tuple(float(v) for v in arg.split(",")) for arg in sys.argv[2:]]
pages = [Image.new("RGB", (int(w), int(h)), "white") for w, h, _ in specs]
pages[0].save(out, "PDF", resolution=specs[0][2], save_all=True, append_images=pages[1:])
`;

/**
 * A mesma página (A4 a 150 dpi, letra de corpo de texto) duas vezes: uma declarada a 150 dpi
 * (595 x 842 pt) e outra a 600 (149 x 210 pt). Tem de parecer página de livro: a regra mira o lado
 * maior da página, e numa faixa com letra enorme ampliar só atrapalha o tesseract.
 */
const MAKE_MIXED = `
import sys
import pikepdf
from PIL import Image, ImageDraw, ImageFont

out, text = sys.argv[1], sys.argv[2]
image = Image.new("RGB", (1240, 1754), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.load_default(size=28)
for line in range(6):
    draw.text((100, 200 + 60 * line), text, fill="black", font=font)
big, small = out + ".a.pdf", out + ".b.pdf"
image.save(big, "PDF", resolution=150)
image.save(small, "PDF", resolution=600)
pdf = pikepdf.open(big)
pdf.pages.extend(pikepdf.open(small).pages)
pdf.save(out)
`;

const SENTENCE = "The quick brown fox jumps over the lazy dog";

interface Prepared {
  oversample: number;
  imagePages: number[];
  groups: { pages: number[]; oversample: number }[];
}

let dir: string;
let skipReason: string | null = null;

async function prep(...pages: [number, number, number][]): Promise<Prepared> {
  const specs = pages.map((page) => page.join(","));
  const source = path.join(dir, `p-${specs.join("_")}.pdf`);
  await run("python3", [path.join(dir, "make.py"), source, ...specs]);
  const { stdout } = await run("python3", [path.join(dir, "lbb_ocr.py"), "prep", source, `${source}.prep.pdf`]);
  return JSON.parse(stdout) as Prepared;
}

beforeAll(async () => {
  try {
    await run("python3", ["-c", "import pikepdf, PIL"]);
  } catch {
    skipReason = "python3 com pikepdf e Pillow não está disponível.";
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "lbb-ocr-oversample-"));
  writeFileSync(path.join(dir, "make.py"), MAKE_PDF);
  writeFileSync(path.join(dir, "make-mixed.py"), MAKE_MIXED);
  writeFileSync(path.join(dir, "lbb_ocr.py"), OCR_PYTHON_SCRIPT);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("a ampliação do OCR", () => {
  it("amplia a página pequena em pontos e pobre em pixels, como a Geometría", async (context) => {
    if (skipReason) context.skip();
    // 908 x 1339 pixels a 600 dpi: página de 109 x 161 pt.
    const result = await prep([908, 1339, 600]);
    expect(result.imagePages).toEqual([1]);
    // Para ~3600 pixels no lado maior: 3600 * 72 / 160,7 ≈ 1613 dpi.
    expect(result.oversample).toBeGreaterThan(1500);
    expect(result.oversample).toBeLessThan(1700);
  });

  it("deixa em 150 a página grande em pontos, como a Aritmética", async (context) => {
    if (skipReason) context.skip();
    // 1262 x 1789 pixels a 72 dpi: página de 1262 x 1789 pt.
    const result = await prep([1262, 1789, 72]);
    expect(result.oversample).toBe(150);
    expect(result.groups).toEqual([{ pages: [1], oversample: 150 }]);
  });

  it("não passa do teto numa página minúscula", async (context) => {
    if (skipReason) context.skip();
    const result = await prep([100, 100, 1200]);
    expect(result.oversample).toBe(2400);
  });

  it("separa em grupos as páginas de tamanhos muito diferentes, como a capa da Geometría", async (context) => {
    if (skipReason) context.skip();
    // Três páginas do miolo (109 x 161 pt) e uma capa de 900 x 1334 pt, as duas a ~600 dpi.
    const result = await prep([908, 1339, 600], [7500, 11117, 600], [908, 1339, 600], [908, 1339, 600]);
    expect(result.imagePages).toEqual([1, 2, 3, 4]);
    expect(result.groups).toHaveLength(2);
    const [core, cover] = result.groups;
    expect(core?.pages).toEqual([1, 3, 4]);
    expect(core?.oversample).toBeGreaterThan(1500);
    expect(cover?.pages).toEqual([2]);
    // A capa fica perto dos 3600 pixels, e não nos 600 milhões.
    expect(cover?.oversample).toBeLessThan(250);
  });
});

describe("o ocrmypdf de verdade, em grupos", () => {
  it("lê as duas páginas de tamanhos diferentes, uma passada por grupo", async (context) => {
    if (skipReason) return context.skip();
    const engine = new OcrmypdfEngine({ baseEnv: process.env, tessdataDir: null, jobs: 2 });
    const availability = await engine.check("eng");
    if (!availability.ok) return context.skip();

    const source = path.join(dir, "mixed.pdf");
    await run("python3", [path.join(dir, "make-mixed.py"), source, SENTENCE]);
    const { stdout } = await run("python3", [path.join(dir, "lbb_ocr.py"), "prep", source, `${source}.prep.pdf`]);
    expect((JSON.parse(stdout) as Prepared).groups).toHaveLength(2);

    const progress: [number, number][] = [];
    const result = await engine.recognize({
      pdf: new Uint8Array(readFileSync(source)),
      languages: "eng",
      signal: new AbortController().signal,
      onStage: () => {},
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(result.pages).toBe(2);
    expect(result.recognizedPages).toBe(2);
    expect(progress.at(-1)).toEqual([2, 2]);

    const output = path.join(dir, "mixed-recognized.pdf");
    writeFileSync(output, result.pdf);
    for (const page of ["1", "2"]) {
      const { stdout: found } = await run("pdftotext", ["-f", page, "-l", page, output, "-"]);
      expect(found.replace(/\s+/g, " ")).toContain("quick brown fox");
    }
  });
});
