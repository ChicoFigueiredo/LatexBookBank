import { describe, expect, it } from "vitest";

import { isSourceAsset } from "@modules/assets/domain/asset-kind";
import { isOcrLanguages, ocrLanguagesFor } from "@modules/ocr/domain/ocr-language";
import { ocrFilename, readOcrMetadata, withOcrMetadata } from "@modules/ocr/domain/ocr-source";
import { pageDoneIn } from "@modules/ocr/infrastructure/ocrmypdf-engine";
import { loadEnv } from "@/shared/config/env";

describe("o idioma do OCR vem do idioma do livro", () => {
  it.each([
    ["spa", "spa"],
    ["es", "spa"],
    ["es-MX", "spa"],
    ["por", "por"],
    ["pt-BR", "por"],
    ["en", "eng"],
  ])("%s lê como %s", (language, expected) => {
    expect(ocrLanguagesFor(language)).toBe(expected);
  });

  it("sem idioma, ou num que o acervo não tem, lê como português com inglês", () => {
    expect(ocrLanguagesFor(null)).toBe("por+eng");
    expect(ocrLanguagesFor("")).toBe("por+eng");
    expect(ocrLanguagesFor("xx")).toBe("por+eng");
  });

  it("só aceita o que o ocrmypdf aceita em -l", () => {
    expect(isOcrLanguages("spa")).toBe(true);
    expect(isOcrLanguages("por+eng")).toBe(true);
    expect(isOcrLanguages("por; rm -rf /")).toBe(false);
    expect(isOcrLanguages("--help")).toBe(false);
    expect(isOcrLanguages("")).toBe(false);
  });
});

describe("o que o acervo guarda do PDF reconhecido", () => {
  const ocr = {
    originalAssetId: "orig-1",
    languages: "spa",
    engine: "ocrmypdf 16.13.0 · tesseract 5.5.0",
    pages: 640,
    recognizedPages: 639,
    createdAt: "2026-11-25T00:00:00.000Z",
  };

  it("vai e volta do metadataJson sem apagar o resto", () => {
    const json = withOcrMetadata(JSON.stringify({ outro: 1 }), ocr);
    expect(JSON.parse(json).outro).toBe(1);
    expect(readOcrMetadata(json)).toEqual(ocr);
  });

  it("metadata que não é de OCR, ou malformada, não vira OCR", () => {
    expect(readOcrMetadata(null)).toBeNull();
    expect(readOcrMetadata("{")).toBeNull();
    expect(readOcrMetadata(JSON.stringify({ ocr: { languages: "spa" } }))).toBeNull();
  });

  it("o nome ganha (OCR) uma vez só", () => {
    expect(ocrFilename("Aritmética.pdf")).toBe("Aritmética (OCR).pdf");
    expect(ocrFilename("Aritmética (OCR).pdf")).toBe("Aritmética (OCR).pdf");
    expect(ocrFilename(null)).toBe("fonte (OCR).pdf");
  });

  it("o PDF digitalizado é patrimônio: fonte, nunca derivado", () => {
    expect(isSourceAsset("SOURCE_PDF_ORIGINAL")).toBe(true);
  });
});

describe("o progresso que o ocrmypdf conta", () => {
  it("lê a página que acabou de ser enxertada ou pulada", () => {
    expect(pageDoneIn("   12 Grafting")).toBe(12);
    expect(pageDoneIn("  640 skipping all processing on this page")).toBe(640);
  });

  it("ignora o resto do que ele escreve", () => {
    expect(pageDoneIn("    3 Running: ['tesseract', '-l', 'spa']")).toBeNull();
    expect(pageDoneIn("Postprocessing...")).toBeNull();
    expect(pageDoneIn("    3 Grafting with ctm pikepdf.Matrix(1, 0, 0, 1, 0, 0)")).toBe(3);
  });
});

describe("a configuração do OCR vem do ambiente", () => {
  const base = { DATABASE_URL: "file:./x.db" };

  it("lê a pasta dos idiomas e o paralelismo", () => {
    const env = loadEnv({ ...base, OCR_TESSDATA_DIR: " /dados/tessdata ", OCR_JOBS: "6" });
    expect(env.ocrTessdataDir).toBe("/dados/tessdata");
    expect(env.ocrJobs).toBe(6);
  });

  it("sem elas, o adaptador escolhe; paralelismo inválido volta ao automático", () => {
    expect(loadEnv(base).ocrTessdataDir).toBeNull();
    expect(loadEnv(base).ocrJobs).toBeNull();
    expect(loadEnv({ ...base, OCR_JOBS: "muitos" }).ocrJobs).toBeNull();
    expect(loadEnv({ ...base, OCR_JOBS: "0" }).ocrJobs).toBeNull();
  });
});
