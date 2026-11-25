/**
 * O que o acervo sabe de um PDF que saiu do reconhecimento de texto.
 *
 * Vive em `Asset.metadataJson`, no asset que virou PDF fonte. É o que liga a versão pesquisável ao
 * arquivo de antes (`originalAssetId`) e o que a tela lê para dizer "este PDF já foi reconhecido".
 */

export interface OcrMetadata {
  /** O asset do PDF de antes — `SOURCE_PDF_ORIGINAL` enquanto este for a fonte do livro. */
  readonly originalAssetId: string;
  /** O pacote do tesseract: `spa`, `por+eng`. */
  readonly languages: string;
  /** `ocrmypdf 16.13.0 · tesseract 5.5.0`. */
  readonly engine: string;
  readonly pages: number;
  /** Páginas que eram só imagem e foram reconhecidas; as outras ficaram como estavam. */
  readonly recognizedPages: number;
  readonly createdAt: string;
}

const KEY = "ocr";

/** Acrescenta o bloco do OCR ao JSON que o asset já tinha, sem apagar o resto. */
export function withOcrMetadata(existing: string | null, ocr: OcrMetadata): string {
  const base = parseObject(existing);
  return JSON.stringify({ ...base, [KEY]: ocr });
}

export function readOcrMetadata(metadataJson: string | null): OcrMetadata | null {
  const value = parseObject(metadataJson)[KEY];
  if (typeof value !== "object" || value === null) return null;
  const { originalAssetId, languages, engine, pages, recognizedPages, createdAt } = value as Record<
    string,
    unknown
  >;
  if (typeof originalAssetId !== "string" || originalAssetId === "") return null;
  return {
    originalAssetId,
    languages: typeof languages === "string" ? languages : "",
    engine: typeof engine === "string" ? engine : "",
    pages: typeof pages === "number" ? pages : 0,
    recognizedPages: typeof recognizedPages === "number" ? recognizedPages : 0,
    createdAt: typeof createdAt === "string" ? createdAt : "",
  };
}

function parseObject(raw: string | null): Record<string, unknown> {
  if (raw === null || raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** "Aritmética.pdf" → "Aritmética (OCR).pdf". Reconhecer de novo não empilha o sufixo. */
export function ocrFilename(original: string | null): string {
  const base = (original ?? "fonte.pdf").replace(/\.pdf$/i, "").replace(/ \(OCR\)$/, "");
  return `${base} (OCR).pdf`;
}
