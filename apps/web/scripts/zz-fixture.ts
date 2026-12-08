// Grava páginas reais do PDF como fixture de teste: bun … zz-fixture.ts <saida.json> nome=pdf:de-ate ...
import { readFileSync, writeFileSync } from "node:fs";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [OUT, ...specs] = process.argv.slice(2);
const result: Record<string, unknown[]> = {};
for (const spec of specs) {
  const [name, rest] = spec.split("=");
  const [pdfPath, range] = rest!.split(":");
  const [a, b] = range!.split("-").map(Number);
  const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(pdfPath!)));
  const pages = [];
  for (let n = a!; n <= (b ?? a!); n++) pages.push(await pdf.readPage(n));
  result[name!] = pages;
  await pdf.close();
}
writeFileSync(OUT!, JSON.stringify(result));
process.exit(0);
