// Roda o perfil sobre páginas do PDF e mostra a proposta.
//   bun --conditions=react-server run scripts/zz-perfil.ts <perfil> <pdf> <de> <ate> [--lista] [--json saida]
import { readFileSync, writeFileSync } from "node:fs";
import { buildLinesWith } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [PROFILE, PDF, A, B, ...rest] = process.argv.slice(2);
const profile = captureProfile(PROFILE!)!;
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
const pages = [];
for (let n = Number(A); n <= Math.min(Number(B), pdf.pageCount); n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
const t0 = Date.now();
const proposal = buildProposal(pages, profile);
console.log("itens:", proposal.items.length, "em", Date.now() - t0, "ms", JSON.stringify(proposal.metrics.byKind));
const vision = proposal.items.filter((i) => i.needsMath);
console.log("pedem visão:", vision.length, JSON.stringify(vision.reduce((m: Record<string, number>, i) => ((m[i.kind] = (m[i.kind] ?? 0) + 1), m), {})));
if (rest.includes("--lista")) {
  for (const i of proposal.items) console.log(`${i.kind.padEnd(14)} p${String(i.pageNumber).padStart(3)} ${i.key.padEnd(24)} ${i.needsMath ? "V" : " "} ${JSON.stringify((i.latex ?? i.text).slice(0, 110))}`);
}
const at = rest.indexOf("--json");
if (at >= 0) writeFileSync(rest[at + 1]!, JSON.stringify(proposal.items, null, 1));
await pdf.close();
process.exit(0);
