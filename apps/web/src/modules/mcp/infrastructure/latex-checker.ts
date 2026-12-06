import "server-only";

import { storage } from "@infrastructure/composition";
import { compileDraft } from "@modules/rendering/application/render-document";
import { QUESTION_PREVIEW_PROFILE } from "@modules/rendering/domain/latex-profile";
import { RendererNotConfiguredError } from "@modules/rendering/domain/renderer-not-configured";
import { questionRenderSource } from "@modules/rendering/infrastructure/prisma-question-render-source";
import { renderWiringFromEnv } from "@modules/rendering/infrastructure/render-wiring";

/**
 * Confere se o LaTeX de uma edição compila **antes** de gravar (ADR 0015).
 *
 * É a mesma compilação de rascunho que a tela de revisão e as ferramentas do agente usam: nada é
 * gravado, e as figuras que o texto cita viajam junto — sem elas toda questão com figura voltaria
 * "File not found" e a edição seria recusada à toa.
 */

export interface LatexCandidate {
  readonly statementLatex?: string;
  readonly solutionLatex?: string;
  readonly answerLatex?: string;
  readonly complementLatex?: string;
  /** O novo texto de alternativas, por id. */
  readonly optionTexts?: Readonly<Record<string, string>>;
}

export interface LatexCheck {
  readonly ok: boolean;
  /** Os erros do compilador, já em linha de texto. Vazio quando `ok`. */
  readonly problems: readonly string[];
}

export interface LatexChecker {
  check(questionId: string, candidate: LatexCandidate): Promise<LatexCheck>;
}

export class RendererLatexChecker implements LatexChecker {
  async check(questionId: string, candidate: LatexCandidate): Promise<LatexCheck> {
    const wiring = renderWiringFromEnv();
    if (wiring === null) throw new RendererNotConfiguredError();

    const source = await questionRenderSource(questionId, storage());
    if (source === null) return { ok: false, problems: ["A questão não existe."] };

    const optionTexts = candidate.optionTexts ?? {};
    const document = {
      ...source.document,
      options: source.document.options.map((option) =>
        optionTexts[option.id] === undefined
          ? option
          : { ...option, statementLatex: optionTexts[option.id] as string },
      ),
    };

    const overrides = {
      ...(candidate.statementLatex === undefined ? {} : { statementLatex: candidate.statementLatex }),
      ...(candidate.solutionLatex === undefined ? {} : { solutionLatex: candidate.solutionLatex }),
      ...(candidate.answerLatex === undefined ? {} : { answerLatex: candidate.answerLatex }),
      ...(candidate.complementLatex === undefined
        ? {}
        : { complementLatex: candidate.complementLatex }),
    };

    const { result } = await compileDraft(
      wiring,
      { ...source, document },
      {
        profile: QUESTION_PREVIEW_PROFILE,
        overrides,
        // A resolução e a resposta só saem no gabarito: sem isto, errar nelas passaria batido.
        includeSolution: true,
      },
    );

    if (result.success) return { ok: true, problems: [] };
    const errors = result.diagnostics.filter((entry) => entry.severity === "error");
    return {
      ok: false,
      problems: (errors.length > 0 ? errors : result.diagnostics)
        .slice(0, 8)
        .map((entry) =>
          entry.line === null ? entry.message : `linha ${entry.line}: ${entry.message}`,
        ),
    };
  }
}
