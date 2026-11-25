import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OcrCancelledError, type OcrStage } from "@modules/ocr/application/ocr-engine";
import { OcrmypdfEngine } from "@modules/ocr/infrastructure/ocrmypdf-engine";
import { OCR_PYTHON_SCRIPT } from "@modules/ocr/infrastructure/ocr-python-script";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const run = promisify(execFile);

/**
 * O OCR de verdade, com o `ocrmypdf`, numa página sintética: uma imagem com texto, e um carimbo de
 * texto real por cima — o caso do Baldor, em miniatura. Pula quando falta o programa ou o idioma.
 *
 * O que se prova: o texto aparece na camada do PDF, a imagem e a geometria são as do original, e o
 * texto antigo da página-imagem não sobrevive.
 */

const SENTENCE = "The quick brown fox jumps over the lazy dog";

let dir: string;
let source: string;
let skipReason: string | null = null;
const engine = new OcrmypdfEngine({ baseEnv: process.env, tessdataDir: null, jobs: 2 });

/** Uma página só imagem, e um carimbo de texto real escrito por cima (como o do Baldor). */
const MAKE_PDF = `
import sys
import pikepdf
from PIL import Image, ImageDraw, ImageFont

out, text, stamp = sys.argv[1], sys.argv[2], sys.argv[3]
image = Image.new("RGB", (1240, 400), "white")
ImageDraw.Draw(image).text((40, 150), text, fill="black", font=ImageFont.load_default(size=52))
image.save(out, "PDF", resolution=150)

if stamp != "-":
    pdf = pikepdf.open(out, allow_overwriting_input=True)
    page = pdf.pages[0]
    font = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
    page.Resources.Font = pikepdf.Dictionary(F1=font)
    extra = pdf.make_stream(("BT /F1 10 Tf 20 20 Td (" + stamp + ") Tj ET").encode())
    page.Contents = pikepdf.Array([page.Contents, extra])
    pdf.save(out)
`;

async function text(pdf: string): Promise<string> {
  const { stdout } = await run("pdftotext", [pdf, "-"]);
  return stdout;
}

beforeAll(async () => {
  const availability = await engine.check("eng");
  if (!availability.ok) {
    skipReason = availability.reason;
    return;
  }
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
  } catch (error) {
    // `pdftotext -v` sai com código 1 em algumas versões; só a ausência do binário importa.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      skipReason = "pdftotext (poppler-utils) não está instalado.";
      return;
    }
  }

  dir = mkdtempSync(path.join(tmpdir(), "lbb-ocr-test-"));
  writeFileSync(path.join(dir, "make.py"), MAKE_PDF);
  source = path.join(dir, "source.pdf");
  await run("python3", [path.join(dir, "make.py"), source, SENTENCE, "CARIMBO ANTIGO"]);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("o ocrmypdf de verdade", () => {
  it("faz uma versão pesquisável: texto novo, imagem e página do original", async (context) => {
    if (skipReason) return context.skip();

    const original = readFileSync(source);
    expect(await text(source)).toContain("CARIMBO ANTIGO");

    const stages: OcrStage[] = [];
    const progress: [number, number][] = [];
    const result = await engine.recognize({
      pdf: new Uint8Array(original),
      languages: "eng",
      signal: new AbortController().signal,
      onStage: (stage) => stages.push(stage),
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(result.pages).toBe(1);
    expect(result.recognizedPages).toBe(1);
    expect(result.engine).toMatch(/ocrmypdf .* · tesseract/);
    expect(stages).toEqual(["PREPARING", "RECOGNIZING", "VERIFYING"]);
    expect(progress[0]).toEqual([0, 1]);
    expect(progress.at(-1)).toEqual([1, 1]);

    const output = path.join(dir, "recognized.pdf");
    writeFileSync(output, result.pdf);
    const found = await text(output);
    expect(found.replace(/\s+/g, " ")).toContain("quick brown fox");
    // A página era uma imagem: o texto que já estava ali é de quem digitalizou, e saiu.
    expect(found).not.toContain("CARIMBO ANTIGO");

    // A mesma imagem, byte a byte, e a mesma página — é o que o script confere antes de aceitar.
    const script = path.join(dir, "lbb_ocr.py");
    writeFileSync(script, OCR_PYTHON_SCRIPT);
    const verified = await run("python3", [script, "verify", source, output, "[1]"]);
    expect(JSON.parse(verified.stdout)).toEqual({ pages: 1, recognized: 1 });
  });

  it("recusa um PDF cuja imagem não é a do original", async (context) => {
    if (skipReason) return context.skip();

    const other = path.join(dir, "other.pdf");
    await run("python3", [path.join(dir, "make.py"), other, "Outra pagina, outra imagem", "-"]);
    const script = path.join(dir, "lbb_ocr.py");
    writeFileSync(script, OCR_PYTHON_SCRIPT);

    await expect(run("python3", [script, "verify", source, other, "[1]"])).rejects.toMatchObject({
      code: 3,
      stderr: expect.stringContaining("imagem da pagina 1"),
    });
  });

  it("cancelar durante o reconhecimento mata o processo e devolve o cancelamento", async (context) => {
    if (skipReason) return context.skip();

    const controller = new AbortController();
    const started = Date.now();
    await expect(
      engine.recognize({
        pdf: new Uint8Array(readFileSync(source)),
        languages: "eng",
        signal: controller.signal,
        onStage: (stage) => {
          if (stage === "RECOGNIZING") controller.abort();
        },
        onProgress: () => undefined,
      }),
    ).rejects.toBeInstanceOf(OcrCancelledError);
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it("diz o que falta quando o idioma não está instalado", async (context) => {
    if (skipReason) return context.skip();

    const availability = await engine.check("xyz");
    expect(availability.ok).toBe(false);
    expect(availability.reason).toContain("xyz");
    expect(availability.reason).toContain("OCR_TESSDATA_DIR");
  });
});
