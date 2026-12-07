import { inkGridOf, redPixelsOf, type InkGrid } from "../domain/recapture/box-tiling";
import type { TileImages } from "../application/recapture-boxes";

/**
 * As duas coisas que a recaptura faz com um PNG: ler a tinta e quadrar a imagem. `@napi-rs/canvas` é o mesmo
 * que o leitor de PDF já usa para renderizar.
 */
export class CanvasTileImages implements TileImages {
  async inkOf(png: Uint8Array): Promise<InkGrid> {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const image = await loadImage(Buffer.from(png));
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return inkGridOf(context.getImageData(0, 0, image.width, image.height).data, image.width, image.height);
  }

  async redPixels(png: Uint8Array): Promise<number> {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const image = await loadImage(Buffer.from(png));
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return redPixelsOf(context.getImageData(0, 0, image.width, image.height).data, image.width, image.height);
  }

  async square(png: Uint8Array): Promise<Uint8Array> {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const image = await loadImage(Buffer.from(png));
    const side = Math.max(image.width, image.height);
    const source = createCanvas(image.width, image.height);
    const sourceContext = source.getContext("2d");
    sourceContext.drawImage(image, 0, 0);
    const background = medianColor(sourceContext.getImageData(0, 0, image.width, image.height).data);

    const canvas = createCanvas(side, side);
    const context = canvas.getContext("2d");
    context.fillStyle = background;
    context.fillRect(0, 0, side, side);
    context.drawImage(image, Math.floor((side - image.width) / 2), Math.floor((side - image.height) / 2));
    return new Uint8Array(canvas.toBuffer("image/png"));
  }
}

/** A cor do papel do recorte: a mediana de uma amostra de pixels (o amarelo da caixa, ou o branco da página). */
export function medianColor(rgba: ArrayLike<number>): string {
  const channels: number[][] = [[], [], []];
  const pixels = Math.floor(rgba.length / 4);
  const step = Math.max(1, Math.floor(pixels / 4000));
  for (let i = 0; i < pixels; i += step) for (let c = 0; c < 3; c++) channels[c]!.push(rgba[i * 4 + c]!);
  const middle = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 255;
  return `rgb(${middle(channels[0]!)}, ${middle(channels[1]!)}, ${middle(channels[2]!)})`;
}
