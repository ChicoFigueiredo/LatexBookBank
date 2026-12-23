import { saveQuestion } from "@modules/questions/application/save-question";
import type { QuestionValidation } from "@modules/questions/application/validate-question";
import type { QuestionEdit, QuestionRepository } from "@modules/questions/domain/question-repository";

import type { Cause } from "../domain/cause";
import { chapterOfKey, type FixField, type ProofCase } from "../domain/cause-proposal";
import { isCalc, type MathCell } from "../domain/cell";
import type { CauseCell, CauseStore } from "./cause-ports";

/**
 * A marcação em lote pela **pessoa** (ADR 0027), e o destino de cada causa: a captura corrige a
 * questão pelo caminho de edição do app, a errata vira Nota de errata, a transcrição entra na fila de
 * refazer e o motor vira Caso de Prova. O destino vem antes da marca: se ele falha, a célula continua
 * sem causa, e rodar de novo repete o que faltou.
 */

export interface MarkDeps {
  readonly store: CauseStore;
  readonly questions: QuestionRepository;
  readonly validation?: QuestionValidation;
  /** Guarda no Histórico o estado da questão antes da correção. */
  readonly recordRevision: (questionId: string, summary: string) => Promise<void>;
  readonly now?: () => Date;
}

export interface MarkOptions {
  readonly publicationId: string;
  /** As células: por chave, ou todas as que têm proposta no capítulo. */
  readonly keys?: readonly string[];
  readonly chapter?: number;
  /** A pessoa discorda da proposta (ou não há proposta) e marca esta causa. */
  readonly cause?: Cause;
  readonly note?: string;
  /** Errata marcada sem proposta (ou contra ela): o que o certo seria. */
  readonly correctAnswer?: string;
  readonly by: string;
  /** `false`: só mostra o que aconteceria. */
  readonly apply: boolean;
  /** Libera a reescrita do texto da questão (captura). */
  readonly confirmTextChanges: boolean;
}

export interface MarkOutcome {
  readonly chave: string;
  readonly cause: Cause | null;
  readonly marked: boolean;
  readonly message: string;
}

export interface MarkReport {
  readonly outcomes: readonly MarkOutcome[];
  /** Os Casos de Prova de cada capítulo tocado: todos os de causa motor, não só os de agora. */
  readonly proofCases: ReadonlyMap<number, readonly ProofCase[]>;
}

const EDIT_FIELD: Readonly<Record<FixField, "statementLatex" | "answerLatex" | "solutionLatex">> = {
  enunciado: "statementLatex",
  resposta: "answerLatex",
  solucao: "solutionLatex",
};

type Destination = { readonly ok: boolean; readonly message: string };

async function correctQuestion(deps: MarkDeps, options: MarkOptions, cell: CauseCell): Promise<Destination> {
  // A correção só vale quando a proposta era de captura: com outra causa, o texto dela não existe.
  const fix = cell.proposal?.cause === "CAPTURA" ? cell.proposal.fix : {};
  if (fix.textoCorrigido === undefined || cell.questionId === null) {
    return { ok: true, message: "captura sem texto corrigido: corrija a questão no editor" };
  }
  const key = EDIT_FIELD[fix.campo ?? "enunciado"];
  const current = await deps.questions.findById(cell.questionId);
  if (current === null) return { ok: false, message: "a questão não existe mais" };
  if (current[key] === fix.textoCorrigido) return { ok: true, message: "o texto já estava corrigido" };
  if (current[key] !== fix.textoAnterior) return { ok: false, message: "a questão mudou depois da proposta: proponha de novo" };
  if (!options.confirmTextChanges) return { ok: false, message: "reescreve a questão: precisa de CONFIRM=yes" };
  if (!options.apply) return { ok: true, message: `reescreveria o campo ${fix.campo ?? "enunciado"} da questão` };
  await deps.recordRevision(cell.questionId, `Correção de captura pela Revisão de fórmulas (${cell.chave})`);
  const edit: QuestionEdit = { [key]: fix.textoCorrigido };
  await saveQuestion(
    deps.questions,
    { questionId: cell.questionId, expectedUpdatedAt: current.updatedAt, edit },
    deps.validation,
  );
  return { ok: true, message: `campo ${fix.campo ?? "enunciado"} da questão corrigido` };
}

const answerOf = (cell: CauseCell): string | null => {
  const parsed = JSON.parse(cell.cellJson) as MathCell;
  const expected = isCalc(parsed) ? parsed.esperado : null;
  return expected && "valor" in expected ? expected.valor : null;
};

async function destinationOf(deps: MarkDeps, options: MarkOptions, cell: CauseCell, cause: Cause, note: string): Promise<Destination> {
  if (cause === "CAPTURA") return correctQuestion(deps, options, cell);
  if (cause === "TRANSCRICAO") return { ok: true, message: "célula na fila de refazer" };
  if (cause === "MOTOR") return { ok: true, message: "vira Caso de Prova" };

  const correct = options.correctAnswer?.trim() || cell.proposal?.fix.respostaCerta;
  if (correct === undefined) return { ok: false, message: "errata sem o que o certo seria (respostaCerta)" };
  if (cell.questionId === null) return { ok: false, message: "errata em célula de teoria: não há questão para a nota" };
  if (options.apply) {
    await deps.store.saveErrata({
      questionId: cell.questionId,
      chave: cell.chave,
      bookAnswer: answerOf(cell) ?? "",
      correctAnswer: correct,
      note,
      by: options.by,
    });
  }
  return { ok: true, message: "Nota de errata na questão" };
}

export async function markCauses(deps: MarkDeps, options: MarkOptions): Promise<MarkReport> {
  if (!options.by.trim()) throw new Error("Diga quem está marcando: a causa é de uma pessoa");
  if (options.keys === undefined && options.chapter === undefined) {
    throw new Error("Diga as chaves das células, ou o capítulo (todas as propostas dele)");
  }
  const publication = await deps.store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);
  const cells = await deps.store.loadCells(options.publicationId);
  const byKey = new Map(cells.map((c) => [c.chave, c]));
  const keys =
    options.keys ??
    cells.filter((c) => chapterOfKey(c.chave) === options.chapter && c.cause === null && c.proposal !== null).map((c) => c.chave);
  const at = (deps.now ?? (() => new Date()))();

  const outcomes: MarkOutcome[] = [];
  const motor = new Map<string, { cell: CauseCell; note: string }>();
  const chapters = new Set<number>();
  for (const chave of keys) {
    const cell = byKey.get(chave);
    const cause = options.cause ?? cell?.proposal?.cause ?? null;
    const refuse = (message: string): void => void outcomes.push({ chave, cause, marked: false, message });
    if (cell === undefined) refuse("célula que não existe neste livro");
    else if (cell.cause !== null) refuse(`já marcada como ${cell.cause}`);
    else if (cause === null) refuse("sem proposta: diga a causa");
    else {
      const note = options.note ?? (cell.proposal?.cause === cause ? cell.proposal.reason : "");
      let destination: Destination;
      try {
        destination = await destinationOf(deps, options, cell, cause, note);
      } catch (error) {
        destination = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      if (!destination.ok) {
        refuse(destination.message);
        continue;
      }
      if (options.apply) {
        await deps.store.markCause(cell.id, { cause, note, by: options.by, at, redo: cause === "TRANSCRICAO" });
      }
      outcomes.push({ chave, cause, marked: options.apply, message: destination.message });
      if (cause === "MOTOR") {
        motor.set(chave, { cell, note });
        const chapter = chapterOfKey(chave);
        if (chapter !== null) chapters.add(chapter);
      }
    }
  }

  for (const cell of cells) {
    const chapter = chapterOfKey(cell.chave);
    if (cell.cause === "MOTOR" && chapter !== null && chapters.has(chapter)) {
      motor.set(cell.chave, { cell, note: cell.causeNote ?? "" });
    }
  }
  const proofCases = new Map<number, ProofCase[]>();
  for (const { cell, note } of [...motor.values()].sort((a, b) => a.cell.chave.localeCompare(b.cell.chave))) {
    const chapter = chapterOfKey(cell.chave) as number;
    proofCases.set(chapter, [
      ...(proofCases.get(chapter) ?? []),
      {
        book: publication.title,
        chapter,
        chave: cell.chave,
        unicode: cell.engineUnicode,
        latex: cell.engineLatex,
        output: cell.unicodeOutput,
        answer: answerOf(cell),
        note: note || null,
      },
    ]);
  }
  return { outcomes, proofCases };
}
