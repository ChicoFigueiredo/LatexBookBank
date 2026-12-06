import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OCR_PYTHON_SCRIPT } from "@modules/ocr/infrastructure/ocr-python-script";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const run = promisify(execFile);

/**
 * A ampliação que o `prep` pede ao `ocrmypdf` (`--oversample`).
 *
 * O caso que a motivou é a *Geometría* do Baldor: o PDF declara 600 dpi numa página de 109 x 161 pt
 * (com `UserUnit`), e a imagem tem só 908 x 1339 pixels. Com o piso fixo de 150 o `ocrmypdf` não
 * ampliava nada e o tesseract lia um terço do texto. O piso agora sai do lado maior da página, e a
 * página grande em pontos (a *Aritmética*, 1789 pt) continua em 150.
 */

const MAKE_PDF = `
import sys
from PIL import Image

out, width, height, resolution = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4])
Image.new("RGB", (width, height), "white").save(out, "PDF", resolution=resolution)
`;

let dir: string;
let skipReason: string | null = null;

async function prep(width: number, height: number, resolution: number): Promise<{ oversample: number; imagePages: number[] }> {
  const source = path.join(dir, `p-${width}-${height}-${resolution}.pdf`);
  await run("python3", [path.join(dir, "make.py"), source, String(width), String(height), String(resolution)]);
  const { stdout } = await run("python3", [path.join(dir, "lbb_ocr.py"), "prep", source, `${source}.prep.pdf`]);
  return JSON.parse(stdout) as { oversample: number; imagePages: number[] };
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
  writeFileSync(path.join(dir, "lbb_ocr.py"), OCR_PYTHON_SCRIPT);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("a ampliação do OCR", () => {
  it("amplia a página pequena em pontos e pobre em pixels, como a Geometría", async (context) => {
    if (skipReason) context.skip();
    // 908 x 1339 pixels a 600 dpi: página de 109 x 161 pt.
    const result = await prep(908, 1339, 600);
    expect(result.imagePages).toEqual([1]);
    // Para ~3600 pixels no lado maior: 3600 * 72 / 160,7 ≈ 1613 dpi.
    expect(result.oversample).toBeGreaterThan(1500);
    expect(result.oversample).toBeLessThan(1700);
  });

  it("deixa em 150 a página grande em pontos, como a Aritmética", async (context) => {
    if (skipReason) context.skip();
    // 1262 x 1789 pixels a 72 dpi: página de 1262 x 1789 pt.
    const result = await prep(1262, 1789, 72);
    expect(result.oversample).toBe(150);
  });

  it("não passa do teto numa página minúscula", async (context) => {
    if (skipReason) context.skip();
    const result = await prep(100, 100, 1200);
    expect(result.oversample).toBe(2400);
  });
});
