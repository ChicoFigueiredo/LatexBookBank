/**
 * A porta do reconhecimento de texto.
 *
 * Recebe os bytes de um PDF e devolve os bytes de outro: **a mesma imagem em cada página, com o
 * texto reconhecido por baixo**, invisível e com uma caixa por palavra. Quem implementa promete o
 * que o resto do app assume — a página tem a mesma geometria, e a imagem não é recomprimida nem
 * rasterizada de novo, porque é a fonte. Uma implementação que não consegue prometer isso falha,
 * em vez de devolver um PDF diferente.
 */

export type OcrStage = "PREPARING" | "RECOGNIZING" | "VERIFYING";

export interface OcrAvailability {
  readonly ok: boolean;
  /** Em português, para a tela dizer o que instalar ou configurar. `null` quando `ok`. */
  readonly reason: string | null;
  /** `ocrmypdf 16.13.0 · tesseract 5.5.0`. */
  readonly engine: string | null;
}

export interface RecognizeInput {
  readonly pdf: Uint8Array;
  /** `spa`, `por+eng`. */
  readonly languages: string;
  /** Cancelar mata o processo e tudo o que ele abriu. */
  readonly signal: AbortSignal;
  readonly onStage: (stage: OcrStage) => void;
  /** Páginas prontas, do total do PDF. */
  readonly onProgress: (done: number, total: number) => void;
  /**
   * A autopausa térmica (ADR 0016): o motor a chama **entre** os processos que abre — nunca com um
   * em andamento — e ela só volta quando a máquina pode trabalhar. Lança `OcrCancelledError` se o
   * pedido foi cancelado enquanto esperava. Ausente, o motor não espera nada e roda cada passada
   * inteira, como sempre rodou.
   */
  readonly beforeStep?: () => Promise<void>;
}

export interface RecognizeResult {
  readonly pdf: Uint8Array;
  readonly pages: number;
  /** As páginas que eram só imagem e foram reconhecidas. */
  readonly recognizedPages: number;
  readonly engine: string;
}

export interface OcrEngine {
  check(languages: string): Promise<OcrAvailability>;
  recognize(input: RecognizeInput): Promise<RecognizeResult>;
}

/** O pedido foi cancelado: não é falha, e a tela diz isso. */
export class OcrCancelledError extends Error {
  constructor() {
    super("O reconhecimento foi cancelado.");
    this.name = "OcrCancelledError";
  }
}

/** O motor rodou e não deu: a mensagem é a que sobrou dele, para quem for depurar. */
export class OcrFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrFailedError";
  }
}
