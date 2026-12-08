// Mede a camada de texto do Guidorizzi: linhas com imagem, com expoente, com marca de derivada perdida.
//   bun --conditions=react-server run scripts/zz-medir.ts <pdf> <passo>
import { readFileSync } from "node:fs";
import { buildLinesWith } from "@modules/scan/domain/page";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [PDF, STEP] = process.argv.slice(2);
const step = Number(STEP ?? 5);
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const total = pdf.pageCount;
let pages = 0, lines = 0, withImage = 0, withSup = 0, lostPrime = 0, bigImages = 0, smallImages = 0, imagesNoLine = 0;
const sizes = new Map<string, number>();
for (let n = 1; n <= total; n += step) {
  const raw = await pdf.readPage(n);
  const page = buildLinesWith(undefined)(raw);
  pages++;
  const imgs = raw.graphics.filter((g) => g.kind === "image");
  for (const g of imgs) {
    const h = g.y1 - g.y0, w = g.x1 - g.x0;
    if (h > 90 && w > 90) bigImages++;
    else smallImages++;
  }
  for (const l of page.lines) {
    lines++;
    const sz = l.size.toFixed(0);
    sizes.set(sz, (sizes.get(sz) ?? 0) + 1);
    if (imgs.some((g) => g.y0 < l.y1 && g.y1 > l.y0 && g.x0 < l.x1 && g.x1 > l.x0 - 2)) withImage++;
    const body = Math.max(...l.spans.map((s) => s.size));
    if (l.spans.some((s) => s.size < body * 0.85 && s.text.trim() !== "")) withSup++;
    if (/[A-Za-z] \(/.test(l.text)) lostPrime++;
  }
}
console.log(JSON.stringify({ pdf: PDF!.split("/").pop(), total, pages, lines, withImage, withSup, lostPrime, bigImages, smallImages, sizes: [...sizes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6) }));
await pdf.close();
process.exit(0);
