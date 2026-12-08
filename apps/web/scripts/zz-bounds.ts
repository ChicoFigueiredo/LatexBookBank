import { readFileSync } from "node:fs";
import { buildLines } from "@modules/scan/domain/page";
import { boundsOf } from "@modules/scan/domain/profiles/book-guidorizzi-v1";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
for (const v of [1, 2, 3, 4]) {
  const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(`/mnt/bak/LatexBookBank/amostras/guidorizzi/pdf/v${v}.pdf`)));
  const pages = [];
  for (let n = 1; n <= pdf.pageCount; n++) pages.push(buildLines(await pdf.readPage(n)));
  console.log(v, pdf.pageCount, JSON.stringify(boundsOf(pages)));
  await pdf.close();
}
process.exit(0);
