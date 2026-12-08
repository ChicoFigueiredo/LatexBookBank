// Mapa de páginas: linhas, títulos de seção, "Exercícios", marcadores, imagens. bun ... zz-mapa.ts <pdf> <de> <ate> [passo]
import { readFileSync } from "node:fs";
import { buildLinesWith } from "@modules/scan/domain/page";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [PDF, A, B, STEP] = process.argv.slice(2);
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const out: string[] = [];
for (let n = Number(A); n <= Math.min(Number(B), pdf.pageCount); n += Number(STEP ?? 1)) {
  const raw = await pdf.readPage(n);
  const page = buildLinesWith(undefined)(raw);
  const arial = (l: (typeof page.lines)[number]) => /Arial/i.test(l.spans[0]?.fontName ?? "");
  const sec = page.lines.filter((l) => arial(l) && /^([A-F]|\d{1,2})\.\d{1,2}\s+\S/.test(l.text)).map((l) => l.text.slice(0, 18));
  const ex = page.lines.filter((l) => /^Exerc[íi]cios\s+\d/.test(l.text)).length;
  const exm = page.lines.filter((l) => /^Exemplo\s+\d/.test(l.text)).length;
  const mk = page.lines.filter((l) => arial(l) && /^\d{1,3}\.(\s|$)/.test(l.text)).length;
  const imgs = raw.graphics.filter((g) => g.kind === "image").length;
  out.push(`${n}:L${page.lines.length}${sec.length ? ` S[${sec.join("|")}]` : ""}${ex ? ` Ex${ex}` : ""}${exm ? ` Em${exm}` : ""}${mk ? ` M${mk}` : ""} I${imgs}`);
}
console.log(out.join("\n"));
await pdf.close();
process.exit(0);
