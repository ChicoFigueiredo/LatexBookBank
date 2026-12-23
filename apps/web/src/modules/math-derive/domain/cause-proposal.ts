import { createHash } from "node:crypto";

import { CAUSES, type Cause } from "./cause";

/**
 * A **proposta** de causa (ADR 0027): o ajudante olha o recorte da página e propõe, com a
 * justificativa. Propor não marca: a marca é de uma pessoa.
 */

export const FIX_FIELDS = ["enunciado", "resposta", "solucao"] as const;
export type FixField = (typeof FIX_FIELDS)[number];

export interface ProposalInput {
  readonly chave: string;
  readonly cause: Cause;
  readonly reason: string;
  /** Captura: o campo inteiro já corrigido. */
  readonly field: FixField;
  readonly correctedText: string | null;
  /** Errata: o que o certo seria. */
  readonly correctAnswer: string | null;
}

/** O que fica guardado junto da proposta. `textoAnterior` é o campo como estava quando ela entrou. */
export interface ProposedFix {
  readonly campo?: FixField;
  readonly textoCorrigido?: string;
  readonly textoAnterior?: string;
  readonly respostaCerta?: string;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** `captura`, `Transcrição`, `MOTOR` → a causa; o que não é causa, `null`. */
export function causeOf(value: unknown): Cause | null {
  const key = (text(value) ?? "").normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  return CAUSES.find((cause) => cause === key) ?? null;
}

/** O `propostas.json` do ajudante: `[{chaveCelula, causa, justificativa, campo?, textoCorrigido?, respostaCerta?}]`. */
export function parseProposals(json: string): { proposals: ProposalInput[]; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(json.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  } catch {
    return { proposals: [], problems: ["as propostas não são JSON"] };
  }
  if (!Array.isArray(raw)) return { proposals: [], problems: ["as propostas não são um array"] };

  const proposals: ProposalInput[] = [];
  const problems: string[] = [];
  for (const entry of raw) {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const chave = text(e["chaveCelula"]);
    if (chave === null) {
      problems.push("proposta sem chaveCelula");
      continue;
    }
    const cause = causeOf(e["causa"]);
    const reason = text(e["justificativa"]);
    const correctAnswer = text(e["respostaCerta"]);
    const field = text(e["campo"]) ?? "enunciado";
    if (cause === null) problems.push(`${chave}: causa desconhecida (${String(e["causa"])})`);
    else if (reason === null) problems.push(`${chave}: sem justificativa`);
    else if (!(FIX_FIELDS as readonly string[]).includes(field)) problems.push(`${chave}: campo desconhecido (${field})`);
    else if (cause === "ERRATA" && correctAnswer === null) problems.push(`${chave}: errata sem respostaCerta`);
    else {
      proposals.push({ chave, cause, reason, field: field as FixField, correctedText: text(e["textoCorrigido"]), correctAnswer });
    }
  }
  return { proposals, problems };
}

export const SAMPLE_FRACTION = 0.05;

/**
 * A amostra das Conferidas que o dono confirma: 5% (para cima) do capítulo, sorteada pelo hash da
 * chave do capítulo com a chave da célula. Rodar de novo dá as mesmas células.
 */
export function sampleOf<T extends { readonly chave: string }>(chapterKey: string, cells: readonly T[]): T[] {
  const draw = (chave: string): string => createHash("sha256").update(`${chapterKey}:${chave}`).digest("hex");
  return cells
    .map((cell) => ({ cell, at: draw(cell.chave) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .slice(0, Math.ceil(cells.length * SAMPLE_FRACTION))
    .map((entry) => entry.cell);
}

/** `cap03-s01.e2#1` → 3. */
export function chapterOfKey(key: string): number | null {
  const found = /^cap(\d+)-/.exec(key);
  return found ? Number(found[1]) : null;
}

/** A Saída é um erro ou uma recusa do motor, e não uma conta feita. */
export const engineRefused = (output: string | null): boolean =>
  output !== null && /^\s*(Erro|inválida)|\(inconclusivo\)/i.test(output);

/**
 * O que falta uma pessoa decidir, e segura o envio do notebook: a célula sem causa marcada que não
 * bateu, tem o gabarito suspeito, escritas que discordam (paridade), foi recusada pelo revisor, não
 * tem veredito, tem causa **proposta**, ou não tem gabarito e o motor não fez a conta (ou há suspeita).
 * A mesma regra na tela, na exportação para o ajudante e no gerador do notebook.
 */
export function needsCause(cell: {
  readonly verdict: string | null;
  readonly parity: boolean | null;
  readonly level: string | null;
  readonly cause: Cause | string | null;
  readonly proposed: boolean;
  readonly output: string | null;
  readonly suspected: boolean;
}): boolean {
  if (cell.cause !== null) return false;
  return (
    cell.proposed ||
    cell.level === "RECUSADA" ||
    cell.parity === false ||
    cell.verdict === null ||
    cell.verdict === "falhou" ||
    cell.verdict === "gabarito_suspeito" ||
    (cell.verdict === "sem_gabarito" && (cell.suspected || engineRefused(cell.output)))
  );
}

/**
 * A amostra do capítulo, sorteada entre as células que bateram (Conferidas e as que já foram
 * Confirmadas): confirmar uma não muda o sorteio das outras.
 */
export function chapterSample<
  T extends { readonly chave: string; readonly verdict: string | null; readonly level: string | null },
>(publicationId: string, chapter: number, cells: readonly T[]): T[] {
  const matched = cells.filter(
    (cell) => cell.level === "CONFERIDA" || (cell.level === "CONFIRMADA" && cell.verdict === "ok"),
  );
  return sampleOf(`${publicationId}:cap${chapter}`, matched);
}

export interface ProofCase {
  readonly book: string;
  readonly chapter: number;
  readonly chave: string;
  readonly unicode: string | null;
  readonly latex: string | null;
  readonly output: string | null;
  readonly answer: string | null;
  readonly note: string | null;
}

const fenced = (value: string | null): string => `\`\`\`\n${value ?? "(vazio)"}\n\`\`\``;

/** O texto do Caso de Prova, para o dono comentar na issue do Math Derive. Nada é publicado daqui. */
export function proofCaseText(cases: readonly ProofCase[]): string {
  return cases
    .map((c) =>
      [
        `### ${c.book} — capítulo ${c.chapter} — \`${c.chave}\``,
        `Entrada (Unicode):\n${fenced(c.unicode)}`,
        `Entrada (LaTeX):\n${fenced(c.latex)}`,
        `Saída do motor:\n${fenced(c.output)}`,
        `Resposta do livro:\n${fenced(c.answer)}`,
        ...(c.note ? [`Nota: ${c.note}`] : []),
      ].join("\n\n"),
    )
    .join("\n\n---\n\n")
    .concat("\n");
}
