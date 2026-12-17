import "server-only";

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { escapeIfProse } from "@modules/latex/domain/latex-escape";
import { cleanLatex } from "@modules/recognition/infrastructure/vision-math-recognizer";

/**
 * Preenche o cache da visão (`--cache` do apply-estat-morettin-salsa-anpec) com leituras que não vieram do Hub.
 *
 * `--exportar-faltas <pasta>` grava, para cada leitura que falta, `<chave>.json` (modo, prompt exato, chave) e
 * `<chave>.png` (o recorte). Quem lê as imagens grava a resposta crua em `<chave>.txt`, na mesma pasta; `fillFaults`
 * limpa essa resposta como o reconhecedor limpa a do modelo (`cleanLatex`, e o escape do modo `text`) e a grava no
 * cache com o mesmo formato e a mesma chave, marcando o modelo como "claude-sonnet (assinatura)".
 */

export const CLAUDE_MODEL = "claude-sonnet (assinatura)";
export const CLAUDE_PROVIDER = "claude-assinatura";

interface FaultFile {
  readonly key: string;
  readonly mode: "display" | "inline" | "mixed" | "text";
  readonly promptDoPerfil: string | null;
  readonly bytes: number;
}

export interface FillReport {
  readonly filled: string[];
  /** Já estavam no cache: nada foi sobrescrito. */
  readonly existing: string[];
  /** Falta sem resposta (`.txt`) na pasta. */
  readonly unanswered: string[];
  /** Resposta que não passou na conferência de forma, com o motivo. */
  readonly rejected: { key: string; reason: string }[];
}

/** O que a resposta não pode ter para entrar no cache (a forma, não a fidelidade: essa é de quem leu). */
export function answerProblem(latex: string): string | null {
  if (latex.trim() === "") return "resposta vazia";
  if (latex.includes("```")) return "cerca de código na resposta";
  let depth = 0;
  for (let at = 0; at < latex.length; at++) {
    const char = latex[at];
    if (char === "\\") {
      at++;
      continue;
    }
    if (char === "{") depth++;
    if (char === "}") depth--;
    if (depth < 0) return "chave fechada sem abrir";
  }
  if (depth !== 0) return "chaves desbalanceadas";
  const dollars = latex.replace(/\\\$/g, "").split("$").length - 1;
  if (dollars % 2 !== 0) return "`$` sem par";
  return null;
}

export function fillFaults(faultsDir: string, cacheDir: string, now: () => Date = () => new Date()): FillReport {
  const report: FillReport = { filled: [], existing: [], unanswered: [], rejected: [] };
  for (const name of readdirSync(faultsDir).filter((file) => /^[0-9a-f]{64}\.json$/.test(file)).sort()) {
    const fault = JSON.parse(readFileSync(path.join(faultsDir, name), "utf8")) as FaultFile;
    const target = path.join(cacheDir, `${fault.key}.json`);
    if (existsSync(target)) {
      report.existing.push(fault.key);
      continue;
    }
    const answerFile = path.join(faultsDir, `${fault.key}.txt`);
    if (!existsSync(answerFile)) {
      report.unanswered.push(fault.key);
      continue;
    }
    const latex = escapeIfProse(cleanLatex(readFileSync(answerFile, "utf8")), fault.mode);
    const problem = answerProblem(latex);
    if (problem !== null) {
      report.rejected.push({ key: fault.key, reason: problem });
      continue;
    }
    const result = { latex, confidence: null, alternatives: [], providerId: CLAUDE_PROVIDER, model: CLAUDE_MODEL, durationMs: 0 };
    writeFileSync(
      target,
      JSON.stringify({ key: fault.key, mode: fault.mode, prompt: fault.promptDoPerfil, bytes: fault.bytes, at: now().toISOString(), ms: 0, result }),
    );
    report.filled.push(fault.key);
  }
  return report;
}
