import { readFileSync } from "node:fs";

import { buildLines, type RawPage } from "../src/modules/scan/domain/page.ts";
import { captureProfile } from "../src/modules/scan/domain/profiles/index.ts";
import { buildProposal } from "../src/modules/scan/domain/structure.ts";

/**
 * Roda um perfil sobre páginas já despejadas (`fis-paginas.ts`) e imprime a proposta: a ferramenta com que se confere um perfil
 * de livro sem banco nem storage.
 *
 *   bun --conditions=react-server run scripts/halliday-pt-proposta.ts <perfil> <paginas.json> [de] [ate] [--tudo]
 */
const [profileId, file, from, to, ...flags] = process.argv.slice(2);
if (!profileId || !file) throw new Error("uso: fis-proposta <perfil> <paginas.json> [de] [ate] [--tudo]");
const profile = captureProfile(profileId);
if (!profile) throw new Error(`perfil desconhecido: ${profileId}`);
const raw = (JSON.parse(readFileSync(file, "utf8")) as { pages: RawPage[] }).pages;
const lo = from && !from.startsWith("--") ? Number(from) : 1;
const hi = to && !to.startsWith("--") ? Number(to) : 9999;
const pages = raw.filter((page) => page.pageNumber >= lo && page.pageNumber <= hi).map((page) => buildLines(page));
const proposal = buildProposal(pages, profile);
const all = [from, to, ...flags].includes("--tudo");
const counts: Record<string, number> = {};
for (const item of proposal.items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
for (const item of proposal.items) {
  if (!all && !["CHAPTER", "SECTION", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "ANSWER", "SUBSECTION"].includes(item.kind)) continue;
  const text = item.text.replace(/\s+/g, " ").slice(0, 70);
  console.log(`${String(item.pageNumber).padStart(3)} ${item.kind.padEnd(14)} ${item.key.padEnd(24)} ${item.needsMath ? "V" : "-"} ${text}`);
}
console.log(JSON.stringify(counts), `needsMath ${proposal.items.filter((item) => item.needsMath).length}/${proposal.items.length}`);
console.log(proposal.warnings.slice(0, 5).join("\n"));
process.exit(0);
