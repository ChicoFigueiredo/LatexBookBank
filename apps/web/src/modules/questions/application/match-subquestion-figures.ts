import { createHash } from "node:crypto";

import type { CorrectionCandidate, CorrectionPlan } from "./correct-subquestions";
import { restructureOf } from "./correct-subquestions";
import { marksOfDecision, subquestionMarks, type SubquestionMarks } from "../domain/subquestion-marks";
import {
  describePairs,
  figureFileOf,
  figureLayout,
  inlineFigures,
  isConfident,
  type FigureLayout,
  type FigurePair,
  type FigurePairing,
} from "../domain/subquestion-figure-pairing";
import { decideSubquestions, type SplitInput, type SubquestionDecision } from "../domain/subquestion-split";

/**
 * Descobre, nas questões que o divisor deixou para revisão por causa das figuras, **qual figura é
 * de qual letra** (ADR 0012: quando o livro põe as partes só nas figuras, a figura da letra é o
 * texto da subquestão). O texto não diz — o scan solta as figuras no fim, na ordem em que as achou,
 * e as colunas do livro embaralham as letras —, então uma IA de visão olha o recorte da página.
 *
 * A IA só **emparelha**: nunca escreve texto. Só vale o emparelhamento completo (toda letra com uma
 * figura distinta, toda figura usada) e com confiança; o que não fechar fica como está. O que fecha
 * vira texto com cada figura junto da sua letra, e quem divide é o mesmo divisor da aprovação.
 *
 * Dois casos:
 * - **enunciado** (a questão ainda não tem filhas): o texto é reescrito, o divisor decide de novo e
 *   a correção grava as filhas; se a resposta também tem figuras sem dono, o mesmo vale para ela;
 * - **resposta** (a questão já tem filhas, e a resposta inteira ficou no pai): cada figura da
 *   resposta vai para a resposta da filha da sua letra.
 *
 * Sem `apply`, é ensaio: nada é escrito.
 */

export type FigurePart = "statement" | "answer";

export interface FigureMatchRequest {
  readonly nodeId: string;
  readonly part: FigurePart;
  readonly layout: FigureLayout;
  /** O arquivo que cada figura cita, na ordem do texto. */
  readonly files: readonly (string | null)[];
}

export interface FigureMatcher {
  /** Olha o recorte da página e emparelha. `null`: a resposta não veio no formato. Falha de rede ou de leitura lança. */
  match(request: FigureMatchRequest): Promise<FigurePairing | null>;
}

export interface FigureMatchCache {
  get(key: string): FigurePairing | undefined;
  set(key: string, value: FigurePairing): void;
  save(): Promise<void>;
}

export interface FigureAnswer {
  readonly pairing: FigurePairing | null;
  readonly cached: boolean;
  readonly error?: string;
}

/** A chave do cache: a questão, a parte e o hash do texto — o texto que mudou pede outra resposta. */
export function figureMatchKey(questionId: string, part: FigurePart, text: string): string {
  return `${questionId}:${part}:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

export class FigureMatchService {
  constructor(
    private readonly matcher: FigureMatcher,
    private readonly cache: FigureMatchCache,
  ) {}

  async match(question: { readonly nodeId: string; readonly questionId: string; readonly part: FigurePart; readonly text: string; readonly layout: FigureLayout }): Promise<FigureAnswer> {
    const key = figureMatchKey(question.questionId, question.part, question.text);
    const known = this.cache.get(key);
    if (known !== undefined) return { pairing: known, cached: true };

    let pairing: FigurePairing | null;
    try {
      pairing = await this.matcher.match({
        nodeId: question.nodeId,
        part: question.part,
        layout: question.layout,
        files: question.layout.figures.map(figureFileOf),
      });
    } catch (error) {
      // Não vai para o cache: a rede que caiu não é uma resposta, e a próxima execução tenta de novo.
      return { pairing: null, cached: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (pairing === null) return { pairing: null, cached: false, error: "a IA não respondeu no formato pedido" };

    this.cache.set(key, pairing);
    await this.cache.save();
    return { pairing, cached: false };
  }
}

/** Uma questão marcada para revisão, como o armazenamento a lê. */
export interface FigureMatchCandidate extends CorrectionCandidate {
  /** As filhas de primeiro nível, na ordem. Vazio: o enunciado ainda não foi dividido. */
  readonly children: readonly { readonly questionId: string; readonly originalLabel: string | null; readonly answerLatex: string }[];
  /** O resumo da última revisão que o divisor deixou ("… A revisar: …"), ou `null`. */
  readonly reviewNote: string | null;
}

export interface AnswerPlan {
  /** O que sobra da resposta no pai. */
  readonly parentAnswer: string;
  readonly childAnswers: readonly { readonly questionId: string; readonly answerLatex: string }[];
  readonly marks: SubquestionMarks;
}

export interface FigureMatchStore {
  publicationTitle(publicationId: string): Promise<string>;
  /** As questões do livro com a tag de revisão das subquestões. */
  candidates(publicationId: string): Promise<readonly FigureMatchCandidate[]>;
  /** Divide o enunciado em filhas (o mesmo passo da correção). */
  applyRestructure(candidate: CorrectionCandidate, plan: Extract<CorrectionPlan, { readonly action: "restructure" }>): Promise<void>;
  /** Grava a resposta de cada filha e o que sobra no pai, e revalida. */
  applyAnswers(candidate: FigureMatchCandidate, plan: AnswerPlan): Promise<void>;
}

export type FigureOutcome =
  /** Emparelhou, gravou (ou gravaria, no ensaio). */
  | "resolved"
  /** A IA não teve confiança, ou o emparelhamento não fechou. */
  | "denied"
  /** Não houve resposta (rede, formato, figura sem lugar na página). */
  | "unavailable"
  /** Emparelhou, mas o divisor continua sem resolver. */
  | "unresolved"
  /** Não é um caso de emparelhar: o motivo não é de figura, ou o número de figuras não é o de letras. */
  | "skipped";

export interface FigureEntry {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly questionId: string;
  readonly originalLabel: string | null;
  readonly scenario: "statement" | "answer" | "other";
  readonly outcome: FigureOutcome;
  readonly detail: string;
  readonly parts: readonly {
    readonly part: FigurePart;
    readonly letters: readonly string[];
    readonly figures: number;
    readonly pairs: readonly FigurePair[] | null;
    readonly confidence: number | null;
    readonly cached: boolean;
    readonly error: string | null;
  }[];
}

export interface FigurePublicationReport {
  readonly publicationId: string;
  readonly title: string;
  /** Questões com a tag de revisão. */
  readonly reviewTagged: number;
  /** As que o motivo de revisão atribui a figuras. */
  readonly figureRelated: number;
  /** Figuras e letras em número diferente: não há emparelhamento completo, e a IA nem é chamada. */
  readonly countMismatch: number;
  readonly asked: number;
  readonly cached: number;
  readonly resolved: number;
  readonly denied: number;
  readonly unavailable: number;
  readonly unresolved: number;
  /** Quantas ficaram sem a tag de revisão. */
  readonly cleared: number;
}

export interface FigureMatchReport {
  readonly applied: boolean;
  readonly publications: readonly FigurePublicationReport[];
  readonly entries: readonly FigureEntry[];
  readonly errors: readonly { readonly nodeId: string; readonly error: string }[];
}

const reasonOf = (decision: SubquestionDecision): string | null =>
  decision.kind === "problem" || decision.kind === "doubtful" ? decision.reason : null;

/**
 * O motivo é de figura do **enunciado ou da resposta**? A lista a)–e) cujas alternativas são figuras
 * ("alternativa sem texto") é outro assunto: a letra da resposta é uma alternativa, e não há
 * subquestão para emparelhar.
 */
const aboutFigures = (reason: string | null): boolean => reason !== null && /figura/i.test(reason) && !/alternativa/i.test(reason);

const letterOfLabel = (label: string | null): string | null => /([a-z])/.exec(label ?? "")?.[1] ?? null;

type Step =
  | { readonly kind: "paired"; readonly pairs: readonly FigurePair[] }
  | { readonly kind: "stop"; readonly outcome: FigureOutcome; readonly detail: string };

export async function matchSubquestionFigures(
  deps: {
    readonly store: FigureMatchStore;
    readonly matcher: FigureMatchService;
    readonly log?: (line: string) => void;
  },
  command: { readonly publicationIds: readonly string[]; readonly apply: boolean },
): Promise<FigureMatchReport> {
  const log = deps.log ?? (() => undefined);
  const publications: FigurePublicationReport[] = [];
  const entries: FigureEntry[] = [];
  const errors: { nodeId: string; error: string }[] = [];

  for (const publicationId of command.publicationIds) {
    const title = await deps.store.publicationTitle(publicationId);
    const candidates = await deps.store.candidates(publicationId);
    const counts = { figureRelated: 0, countMismatch: 0, asked: 0, cached: 0, resolved: 0, denied: 0, unavailable: 0, unresolved: 0, cleared: 0 };
    log(`${title}: ${candidates.length} questões com a tag de revisão`);

    for (const candidate of candidates) {
      const parts: FigureEntry["parts"][number][] = [];
      const entry = (scenario: FigureEntry["scenario"], outcome: FigureOutcome, detail: string): FigureEntry => ({
        publicationId,
        nodeId: candidate.nodeId,
        questionId: candidate.questionId,
        originalLabel: candidate.originalLabel,
        scenario,
        outcome,
        detail,
        parts,
      });

      /** Pergunta à IA (ou ao cache) e confere: só o emparelhamento completo e confiante passa. */
      const ask = async (part: FigurePart, text: string, layout: FigureLayout): Promise<Step> => {
        const answer = await deps.matcher.match({ nodeId: candidate.nodeId, questionId: candidate.questionId, part, text, layout });
        counts.asked++;
        if (answer.cached) counts.cached++;
        parts.push({
          part,
          letters: layout.letters,
          figures: layout.figures.length,
          pairs: answer.pairing?.pairs ?? null,
          confidence: answer.pairing?.confidence ?? null,
          cached: answer.cached,
          error: answer.error ?? null,
        });
        if (answer.pairing === null) return { kind: "stop", outcome: "unavailable", detail: answer.error ?? "sem resposta" };
        if (!isConfident(answer.pairing)) {
          return { kind: "stop", outcome: "denied", detail: `confiança ${answer.pairing.confidence} abaixo do mínimo` };
        }
        return { kind: "paired", pairs: answer.pairing.pairs };
      };

      try {
        const result = candidate.children.length === 0 ? await statementCase(candidate, ask) : await answerCase(candidate, ask);
        if (result === null) {
          entries.push(entry("other", "skipped", "o motivo da revisão não é de figura"));
          continue;
        }
        counts.figureRelated++;
        if (result.outcome === "skipped") counts.countMismatch++;
        else counts[result.outcome === "resolved" ? "resolved" : result.outcome]++;

        if (result.outcome === "resolved" && result.write !== null) {
          if (command.apply) await result.write();
          if (result.cleared) counts.cleared++;
        }
        entries.push(entry(result.scenario, result.outcome, result.detail));
      } catch (error) {
        errors.push({ nodeId: candidate.nodeId, error: error instanceof Error ? error.message : String(error) });
      }
    }

    publications.push({ publicationId, title, reviewTagged: candidates.length, ...counts });
    log(`  ${JSON.stringify(counts)}`);
  }

  return { applied: command.apply, publications, entries, errors };

  /* ----------------------------------------------------------------------------------------------
   * Os dois casos. Devolvem `null` quando a questão não é de figura.
   * -------------------------------------------------------------------------------------------- */

  type Result = {
    readonly scenario: "statement" | "answer";
    readonly outcome: FigureOutcome;
    readonly detail: string;
    readonly write: (() => Promise<void>) | null;
    readonly cleared: boolean;
  };
  type Ask = (part: FigurePart, text: string, layout: FigureLayout) => Promise<Step>;

  async function statementCase(candidate: FigureMatchCandidate, ask: Ask): Promise<Result | null> {
    let current: SplitInput = candidate.input;
    if (!aboutFigures(reasonOf(decideSubquestions(current)))) return null;

    const notes: string[] = [];
    const done = new Set<FigurePart>();
    // O enunciado primeiro; se, resolvido ele, a resposta também tem figuras sem dono, a resposta.
    for (let round = 0; round < 2; round++) {
      const reason = reasonOf(decideSubquestions(current));
      if (!aboutFigures(reason)) break;
      const part: FigurePart = /resposta/i.test(reason ?? "") ? "answer" : "statement";
      const label = part === "answer" ? "resposta" : "enunciado";
      const skipped = (why: string): Result => ({ scenario: "statement", outcome: "skipped", detail: `${label}: ${why}`, write: null, cleared: false });
      // A mesma parte de novo: o emparelhamento não bastou para o divisor, e perguntar outra vez não muda isso.
      if (done.has(part)) return { scenario: "statement", outcome: "unresolved", detail: `emparelhou (${notes.join("; ")}), mas o divisor segue sem dividir: ${reason ?? ""}`, write: null, cleared: false };
      const text = part === "statement" ? current.statementLatex : current.answerLatex;

      const layout = figureLayout(text);
      if (layout === null) return skipped("sem lista de letras limpa e figuras no fim");
      if (layout.letters.length !== layout.figures.length) return skipped(`${layout.letters.length} letra(s) e ${layout.figures.length} figura(s): não casam`);

      // Antes de gastar a IA no enunciado: se ele se resolvesse, a resposta também teria como se resolver?
      if (part === "statement") {
        const trial = inlineFigures(text, layout.letters.map((letter, index) => ({ letter, figure: index + 1 })));
        if (trial !== null) {
          const next = reasonOf(decideSubquestions({ ...current, statementLatex: trial }));
          if (aboutFigures(next) && /resposta/i.test(next ?? "")) {
            const answerLayout = figureLayout(current.answerLatex);
            if (answerLayout === null) return skipped("a resposta também tem figuras, e sem lista de letras limpa");
            if (answerLayout.letters.length !== answerLayout.figures.length) {
              return skipped(`a resposta tem ${answerLayout.letters.length} letra(s) e ${answerLayout.figures.length} figura(s): não casam`);
            }
          }
        }
      }

      const step = await ask(part, text, layout);
      if (step.kind === "stop") return { scenario: "statement", outcome: step.outcome, detail: step.detail, write: null, cleared: false };

      const rewritten = inlineFigures(text, step.pairs);
      if (rewritten === null) return { scenario: "statement", outcome: "unresolved", detail: "o texto não aceitou o emparelhamento", write: null, cleared: false };
      current = part === "statement" ? { ...current, statementLatex: rewritten } : { ...current, answerLatex: rewritten };
      notes.push(`${label}: ${describePairs(step.pairs)}`);
      done.add(part);
    }

    const decision = decideSubquestions(current);
    const restructure = restructureOf(decision);
    if (restructure === null || notes.length === 0) {
      return {
        scenario: "statement",
        outcome: "unresolved",
        detail: `emparelhou (${notes.join("; ")}), mas o divisor segue sem dividir: ${reasonOf(decision) ?? decision.kind}`,
        write: null,
        cleared: false,
      };
    }

    const marks = marksOfDecision(decision, { viaAi: `figuras emparelhadas — ${notes.join("; ")}` });
    const stillPending = marks?.tags.includes("subquestoes-revisar") ?? false;
    const plan: Extract<CorrectionPlan, { readonly action: "restructure" }> = { action: "restructure", restructure, marks };
    return {
      scenario: "statement",
      outcome: "resolved",
      detail: `${restructure.parts.length} subquestões (${notes.join("; ")})${stillPending ? `; segue para revisão: ${reasonOf(decision) ?? ""}` : ""}`,
      write: () => deps.store.applyRestructure(candidate, plan),
      cleared: !stillPending,
    };
  }

  async function answerCase(candidate: FigureMatchCandidate, ask: Ask): Promise<Result | null> {
    // O motivo está na revisão: a resposta inteira ficou no pai por causa das figuras.
    const reasonText = /A revisar:(.*)$/s.exec(candidate.reviewNote ?? "")?.[1] ?? "";
    if (!aboutFigures(reasonText) || !/resposta/i.test(reasonText)) return null;

    const text = candidate.input.answerLatex;
    const layout = figureLayout(text);
    const letters = candidate.children.map((child) => letterOfLabel(child.originalLabel));
    const fail = (outcome: FigureOutcome, detail: string): Result => ({ scenario: "answer", outcome, detail, write: null, cleared: false });
    if (layout === null || layout.letters.length !== layout.figures.length) {
      return fail("skipped", layout === null ? "resposta sem lista de letras limpa e figuras no fim" : `${layout.letters.length} letra(s) e ${layout.figures.length} figura(s) na resposta: não casam`);
    }
    if (letters.some((letter) => letter === null) || [...layout.letters].sort().join("") !== [...letters].sort().join("")) {
      return fail("skipped", "as letras da resposta não são as das filhas");
    }
    if (candidate.children.some((child) => child.answerLatex.trim() !== "")) return fail("skipped", "alguma filha já tem resposta");

    const step = await ask("answer", text, layout);
    if (step.kind === "stop") return fail(step.outcome, step.detail);
    const rewritten = inlineFigures(text, step.pairs);
    if (rewritten === null) return fail("unresolved", "o texto não aceitou o emparelhamento");

    // A repartição é a do divisor: um enunciado só de letras, e a resposta com cada figura na sua.
    const ordered = [...candidate.children].sort((a, b) => (letterOfLabel(a.originalLabel) ?? "").localeCompare(letterOfLabel(b.originalLabel) ?? ""));
    const skeleton = ordered.map((child) => `${child.originalLabel ?? ""} x`).join("\n");
    const decision = decideSubquestions({ type: "DISCURSIVE", statementLatex: skeleton, answerLatex: rewritten, solutionLatex: "", options: [] });
    if (decision.kind !== "split" || decision.parts.length !== ordered.length) {
      return fail("unresolved", `emparelhou (${describePairs(step.pairs)}), mas a resposta não se reparte: ${reasonOf(decision) ?? decision.kind}`);
    }
    const childAnswers = ordered.map((child, index) => ({ questionId: child.questionId, answerLatex: decision.parts[index]?.answerLatex ?? "" }));
    if (childAnswers.some((child) => child.answerLatex.trim() === "")) return fail("unresolved", "alguma filha ficou sem resposta");

    const marks = subquestionMarks({
      restructured: `resposta repartida pelas ${ordered.length} subquestões, com as figuras emparelhadas pela IA que olhou o PDF (resposta: ${describePairs(step.pairs)})`,
      review: null,
    });
    if (marks === null) return fail("unresolved", "sem marca");
    const plan: AnswerPlan = { parentAnswer: decision.answerLatex, childAnswers, marks };
    return {
      scenario: "answer",
      outcome: "resolved",
      detail: `resposta repartida (${describePairs(step.pairs)})`,
      write: () => deps.store.applyAnswers(candidate, plan),
      cleared: true,
    };
  }
}
