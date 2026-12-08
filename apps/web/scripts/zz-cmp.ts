import { readFileSync } from "node:fs";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
const [PDF, STEP] = process.argv.slice(2);
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const out: string[] = [];
for (let n = 1; n <= pdf.pageCount; n += Number(STEP)) {
  const raw = await pdf.readPage(n);
  out.push(`${n}:${raw.spans.reduce((s, x) => s + x.text.replace(/\s/g, "").length, 0)}`);
}
console.log(out.join(" "));
await pdf.close();
process.exit(0);
