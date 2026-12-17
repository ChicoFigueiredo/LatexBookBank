/**
 * Grava no cache da visão as respostas das leituras que `--exportar-faltas` pediu.
 *
 *   bun --conditions=react-server run scripts/preencher-cache-faltas.ts --faltas <pasta> --cache <pasta do cache>
 *
 * Cada `<chave>.txt` na pasta das faltas é a resposta crua de quem leu o recorte `<chave>.png` (modelo marcado como
 * "claude-sonnet (assinatura)"). Não sobrescreve o que o cache já tem. Ver `vision-cache-faults.ts`.
 */
import { existsSync } from "node:fs";

import { fillFaults } from "@modules/scan/infrastructure/vision-cache-faults";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const faults = option("faltas");
const cache = option("cache");
if (!faults || !cache || !existsSync(faults) || !existsSync(cache)) {
  throw new Error("Informe --faltas <pasta das faltas exportadas> --cache <pasta do cache> (as duas precisam existir).");
}
const report = fillFaults(faults, cache);
console.log(
  `preenchidas ${report.filled.length}, já no cache ${report.existing.length}, sem resposta ${report.unanswered.length}, rejeitadas ${report.rejected.length}`,
);
for (const item of report.rejected) console.log(`  rejeitada ${item.key.slice(0, 12)}: ${item.reason}`);
process.exit(0);
