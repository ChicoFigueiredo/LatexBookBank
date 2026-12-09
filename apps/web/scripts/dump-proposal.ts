import { readFileSync } from "node:fs";

import { buildLines, type RawPage } from "../src/modules/scan/domain/page.ts";
import { captureProfile } from "../src/modules/scan/domain/profiles/index.ts";
import { buildProposal } from "../src/modules/scan/domain/structure.ts";

/**
 * Roda o perfil sobre um JSON de `dump-pages.ts` e mostra a estrutura (chave, tipo, página, texto) — o ensaio sem banco.
 *
 *   bun run scripts/dump-proposal.ts <perfil> <pages.json> [de] [até] [--kinds EXERCISE,CHAPTER] [--text]
 */
const args = process.argv.slice(2);
const kindsAt = args.indexOf("--kinds");
const kinds = kindsAt >= 0 ? new Set(args[kindsAt + 1]!.split(",")) : null;
if (kindsAt >= 0) args.splice(kindsAt, 2);
const [profileId, file, fromArg, toArg] = args.filter((arg) => !arg.startsWith("--"));
const withText = args.includes("--text");
if (!profileId || !file) throw new Error("uso: dump-proposal.ts <perfil> <pages.json> [de] [até]");
const from = fromArg ? Number(fromArg) : 0;
const to = toArg ? Number(toArg) : Infinity;
const pages = (JSON.parse(readFileSync(file, "utf8")) as RawPage[]).filter((page) => page.pageNumber >= from && page.pageNumber <= to);
const profile = captureProfile(profileId);
if (!profile) throw new Error(`perfil desconhecido: ${profileId}`);
const proposal = buildProposal(pages.map((raw) => buildLines(raw)), profile);
const counts: Record<string, number> = {};
let vision = 0;
for (const item of proposal.items) {
  counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  if (item.needsMath) vision++;
  if (kinds && !kinds.has(item.kind)) continue;
  console.log(`p${item.pageNumber} ${item.kind.padEnd(14)} ${item.needsMath ? "V" : " "} ${item.key.padEnd(34)} ${withText ? JSON.stringify(item.text.slice(0, 160)) : (item.title ?? item.text).slice(0, 60).replace(/\n/g, " ")}`);
}
console.log(JSON.stringify(counts), `needsMath ${vision}`);
