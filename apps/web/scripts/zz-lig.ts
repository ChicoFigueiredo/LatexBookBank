import { readFileSync } from "node:fs";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
const [PDF, STEP, MAP] = process.argv.slice(2);
const rep = JSON.parse(readFileSync(MAP!, "utf8")) as Record<string, string>;
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const byFont = new Map<string, number>();
const ex = new Map<string, number>();
let total = 0;
for (let n = 1; n <= pdf.pageCount; n += Number(STEP)) {
  const raw = await pdf.readPage(n);
  for (const s of raw.spans) {
    for (const w of s.text.match(/[A-Za-zÀ-ÿ]{3,}/g) ?? []) {
      if (rep[w]) {
        const f = s.fontName.replace(/^[A-Z]+\+/, "");
        byFont.set(f, (byFont.get(f) ?? 0) + 1);
        ex.set(`${w}->${rep[w]}`, (ex.get(`${w}->${rep[w]}`) ?? 0) + 1);
        total++;
      }
    }
  }
}
console.log(total, JSON.stringify([...byFont.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)));
console.log(JSON.stringify([...ex.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)));
await pdf.close();
process.exit(0);
