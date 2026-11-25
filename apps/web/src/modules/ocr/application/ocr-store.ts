/**
 * O que o reconhecimento precisa ler e gravar do acervo.
 *
 * Interface do módulo, como as do scan: a implementação é Prisma, e os casos de uso rodam nos
 * testes com um dublê em memória.
 */

export interface OcrAsset {
  readonly assetId: string;
  readonly workspaceId: string;
  readonly storageKey: string;
  readonly filename: string | null;
  readonly sizeBytes: number;
  readonly metadataJson: string | null;
}

export interface OcrBook {
  readonly publicationId: string;
  readonly workspaceId: string;
  /** `Publication.language`, como foi cadastrado. */
  readonly language: string | null;
  /** O PDF fonte de agora; `null` quando o livro não tem. */
  readonly source: OcrAsset | null;
  /**
   * O PDF de antes do reconhecimento, quando a fonte de agora saiu dele. É daqui — e não da fonte
   * pesquisável — que um novo reconhecimento parte: reconhecer de novo é refazer, não empilhar.
   */
  readonly original: OcrAsset | null;
  /**
   * Quantas páginas a última varredura achou sem camada de texto neste PDF fonte, ou `null` quando
   * não houve varredura dele. É a pista de que o reconhecimento serve, sem abrir o PDF para isso.
   */
  readonly scannedPages: number | null;
}

export interface SwapSourceInput {
  readonly publicationId: string;
  readonly workspaceId: string;
  /** A fonte que o livro tinha quando o trabalho começou. A troca só vale se ainda for ela. */
  readonly expectedSourceAssetId: string;
  /** O PDF de antes: passa a `SOURCE_PDF_ORIGINAL`. */
  readonly originalAssetId: string;
  readonly stored: {
    readonly storageKey: string;
    readonly sha256: string;
    readonly sizeBytes: number;
  };
  readonly filename: string;
  readonly metadataJson: string;
}

export interface OcrStore {
  read(publicationId: string): Promise<OcrBook | null>;
  /** O asset novo, o original reclassificado e a fonte trocada: tudo numa transação, ou nada. */
  swapSource(input: SwapSourceInput): Promise<{ readonly assetId: string }>;
  /** A fonte volta a ser o original. A versão pesquisável continua no acervo. */
  restoreOriginal(input: {
    readonly publicationId: string;
    readonly expectedSourceAssetId: string;
    readonly originalAssetId: string;
  }): Promise<void>;
}
