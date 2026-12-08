// Calibra os títulos: bun --conditions=react-server run scripts/zz-titulos.ts <pdf> <de> <ate>
import { readFileSync } from "node:fs";
import { buildLinesWith } from "@modules/scan/domain/page";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [PDF, A, B, PATTERN] = process.argv.slice(2);
const re = new RegExp(PATTERN ?? "^(\\d{1,2}\\.\\d{1,2}\\s+\\S|Exemplo\\s+\\d|Exerc[íi]cios\\s+\\d|Teorema|Defini|Observa)");
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const seen = new Map<string, number>();
for (let n = Number(A); n <= Math.min(Number(B), pdf.pageCount); n++) {
  const page = buildLinesWith(undefined)(await pdf.readPage(n));
  for (const l of page.lines) {
    if (!re.test(l.text)) continue;
    const fonts = [...new Set(l.spans.map((s) => s.fontName.replace(/^[A-Z]+\+/, "")))].join(",");
    const sig = `${l.text.replace(/[\d]+/g, "N").slice(0, 28)} | sz${l.size.toFixed(1)} ${l.bold ? "B" : "-"}${l.italic ? "I" : "-"} ${fonts} x${Math.round(l.x0)}`;
    const k = sig;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
}
for (const [k, v] of [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(String(v).padStart(4), k);
await pdf.close();
process.exit(0);
