import type { PagePixels, RawPage } from "@modules/scan/domain/page";
import type { NormalizedBox } from "@/shared/geometry/normalized-box";

/**
 * O PDF aberto, do ponto de vista do scan.
 *
 * Interface do módulo, e não de `shared/ports`: não é fronteira de infraestrutura nova (D46) —
 * é a forma como o scan usa a biblioteca de PDF que o projeto já tem, e existe para que o caso de
 * uso rode nos testes com páginas sintéticas, sem abrir arquivo nenhum.
 *
 * Aberto **uma vez por execução** (§51 do prompt 03): reabrir o PDF a cada página ou a cada
 * elemento é o que torna um livro de 600 páginas lento sem motivo.
 */
export interface OpenedPdf {
  readonly pageCount: number;
  readPage(pageNumber: number): Promise<RawPage>;
  /** PNG de um trecho da página, para o reconhecimento matemático e para o recorte (D52). */
  /**
   * O trecho da página como imagem. As `masks` saem pintadas de branco: a figura que é item próprio
   * não vai ao reconhecimento do texto em volta dela (D78).
   */
  renderRegion(pageNumber: number, box: NormalizedBox, dpi: number, masks?: readonly NormalizedBox[]): Promise<Uint8Array>;
  /**
   * A página inteira renderizada como pixels RGBA, para os perfis que leem cor (`pixelGraphics`).
   * Opcional: o leitor de teste, de páginas sintéticas, não renderiza.
   */
  readPixels?(pageNumber: number, dpi: number): Promise<PagePixels>;
  close(): Promise<void>;
}

export interface PdfDocumentOpener {
  open(bytes: Uint8Array): Promise<OpenedPdf>;
}

/**
 * O recorte que saiu em branco.
 *
 * Todo trecho que o scan pede ao `renderRegion` foi medido sobre texto ou desenho da página: se a
 * renderização volta vazia, o defeito é da renderização — já foi uma página digitalizada inteira
 * desenhada em branco, sem erro nenhum — e **não** do livro. Mandar esse recorte à IA de visão é
 * pedir que ela invente o texto; por isso o item recebe um aviso e a chamada não acontece.
 */
export class BlankRegionError extends Error {
  constructor(
    readonly pageNumber: number,
    readonly box: NormalizedBox,
  ) {
    super(`o recorte da página ${pageNumber} saiu em branco (a renderização falhou, o texto não foi enviado à IA)`);
    this.name = "BlankRegionError";
  }
}

/** Abaixo disto, na luminância (0 a 255), o pixel é tinta; o papel de um livro digitalizado fica acima. */
const INK_LUMINANCE = 215;
/** Fração mínima de pixels de tinta: um traço fino ainda passa, a poeira do scanner não. */
const MIN_INK_RATIO = 0.0003;

/** Quase todo branco? `rgba` é o recorte em RGBA, quatro bytes por pixel. */
export function isBlankRegion(rgba: ArrayLike<number>): boolean {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels === 0) return true;

  let ink = 0;
  for (let i = 0; i < pixels; i++) {
    const at = i * 4;
    const alpha = rgba[at + 3]! / 255;
    // Transparente conta como papel: o recorte vai sobre fundo branco.
    const luminance = 255 - alpha * (255 - (0.299 * rgba[at]! + 0.587 * rgba[at + 1]! + 0.114 * rgba[at + 2]!));
    if (luminance < INK_LUMINANCE) ink++;
  }

  return ink < Math.max(2, pixels * MIN_INK_RATIO);
}
