import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import { answerLatex, figureLatex, modelLatex, withLatexSymbols } from "./approval-latex";
import { digitalLatexProblem as latexProblem, withoutUnsupported } from "./digital-capture-guard";
import { segmentProblem } from "./latex-guard";
import { repairLatex } from "./latex-repair";
import { keepsModel } from "./recognition-drift";
import { FIGURE_CLOSE, FIGURE_OPEN, VISION_CLOSE, VISION_OPEN } from "./resolution-layout";
import type { ScanItem } from "./scan-item";

/**
 * O LaTeX que uma resolução leva ao livro resolvido: a página decodificada é a base, a visão é
 * exceção local, e **nada que não compila sai daqui**.
 *
 * Quem escreve o texto é o perfil (`resolution-layout.ts`): cada faixa que a geometria explicou já
 * é LaTeX, e a que não explicou é um marcador no lugar dela, com o texto decodificado de reserva e o
 * recorte que a visão lê. Aqui, na hora de usar:
 *
 * 1. o que a pessoa revisou vale como ela deixou — se compila;
 * 2. com reconhecimento por faixa, cada faixa passa pelas travas (`latex-guard.ts`) e, se falha,
 *    fica o texto decodificado dela, com o motivo na lista;
 * 3. com reconhecimento do item inteiro (o de antes das faixas, e o do Solucionario), o texto
 *    inteiro passa pelas mesmas travas, e, se falha, volta o decodificado;
 * 4. as figuras entram no lugar em que a página as tem; a que não tem lugar vai ao fim.
 *
 * As travas valem também para o reconhecimento que já estava guardado: nada chama a IA de novo.
 */

export interface ResolutionBody {
  readonly latex: string;
  /** Por que a visão (ou a revisão) não valeu, uma linha por trecho: vira "A revisar" na questão. */
  readonly problems: readonly string[];
  /** Quantas faixas foram lidas pela visão e valeram. */
  readonly accepted: number;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): readonly string[] => (Array.isArray(value) ? value.map(String) : []);

/** Troca cada marcador de faixa pelo texto dela. */
export function fillTemplate(template: string, pieces: readonly string[]): string {
  return template.replace(new RegExp(`${VISION_OPEN}(\\d+)${VISION_CLOSE}`, "g"), (_, index: string) => pieces[Number(index)] ?? "");
}

/** Troca cada marcador de figura pelo ambiente dela; devolve também as figuras que tiveram lugar. */
function placeFigures(template: string, figures: readonly ScanItem[]): { latex: string; placed: Set<string> } {
  const byKey = new Map(figures.map((figure) => [figure.key, figure]));
  const placed = new Set<string>();
  const latex = template.replace(new RegExp(`${FIGURE_OPEN}([^${FIGURE_CLOSE}]*)${FIGURE_CLOSE}`, "g"), (_, key: string) => {
    const figure = byKey.get(key);
    if (!figure) return "";
    placed.add(key);
    return figureLatex(figure);
  });
  return { latex, placed };
}

/** O texto decodificado, escapado: a reserva que compila quando tudo o mais falha. */
const decodedFallback = (item: ScanItem): string =>
  item.text
    .split("\n")
    .map((line, index) => escapeLatexText(withoutUnsupported(index === 0 ? line.replace(/^\s*\d{1,4}\s?\.\s*/, "") : line)).trim())
    .filter((line) => line !== "")
    .join("\n\n");

const joinParts = (parts: readonly string[]): string => parts.filter((part) => part.trim() !== "").join("\n\n");

export function resolutionBody(item: ScanItem, figures: readonly ScanItem[]): ResolutionBody {
  const problems: string[] = [];
  let accepted = 0;
  const template = text(item.metadata["latexTemplate"]);
  const composed = item.metadata["composed"] === 1;
  const fallbacks = list(item.metadata["visionFallbacks"]);
  const texts = list(item.metadata["visionTexts"]);

  /** O corpo sem a visão: o texto montado da página, com as figuras no lugar. */
  const base = (): { latex: string; placed: Set<string> } => {
    if (template !== null) return placeFigures(fillTemplate(template, fallbacks), figures);
    if (composed && item.latex !== null && item.latex.trim() !== "") return { latex: item.latex, placed: new Set() };
    return { latex: decodedFallback(item), placed: new Set() };
  };
  const withLeftoverFigures = (body: string, placed: ReadonlySet<string>): string =>
    joinParts([body, ...figures.filter((figure) => !placed.has(figure.key)).map(figureLatex)]);

  // 1. O que a pessoa revisou.
  if (item.reviewedLatex !== null) {
    const reviewed = withLatexSymbols(item.reviewedLatex).trim();
    const problem = latexProblem(reviewed);
    if (problem === null) return { latex: joinParts([reviewed, ...figures.map(figureLatex)]), problems, accepted };
    problems.push(`o LaTeX revisado não compila (${problem}); entrou o texto da página`);
  }

  // 2. A visão por faixa, com as travas em cada uma.
  const segments = item.reviewedLatex === null ? item.mathResult?.segments : undefined;
  if (template !== null && segments !== undefined) {
    const pieces = fallbacks.map((fallback, index) => {
      const candidate = segments[index];
      if (candidate === undefined || candidate.trim() === "") return fallback;
      const cleaned = repairLatex(withLatexSymbols(modelLatex(candidate)).trim());
      const expected = texts[index] ?? null;
      const problem =
        segmentProblem(cleaned, expected) ?? (expected !== null && !keepsModel(expected, cleaned) ? "o reconhecimento não concorda com o texto da página" : null);
      if (problem !== null) {
        problems.push(`faixa ${index + 1}: ${problem}`);
        return fallback;
      }
      accepted++;
      return cleaned;
    });
    const placed = placeFigures(fillTemplate(template, pieces), figures);
    const body = withLeftoverFigures(placed.latex, placed.placed);
    const problem = latexProblem(body);
    if (problem === null) return { latex: body, problems, accepted };
    problems.push(`o texto montado não compila (${problem}); entrou o texto decodificado da página`);
    return { latex: safeBody(item, figures, base, problems), problems, accepted: 0 };
  }

  // 3. A visão do item inteiro (o reconhecimento de antes das faixas, e o do Solucionario).
  if (item.reviewedLatex === null && item.mathResult !== null && segments === undefined) {
    const whole = repairLatex(answerLatex(item, figures).trim());
    const problem = latexProblem(whole) ?? segmentProblem(whole, item.text);
    if (problem === null) return { latex: whole, problems, accepted: 1 };
    problems.push(`o reconhecimento do item inteiro não vale (${problem}); entrou o texto decodificado da página`);
    return { latex: safeBody(item, figures, base, problems), problems, accepted: 0 };
  }

  // 4. Só a página.
  const { latex, placed } = base();
  const body = template !== null ? withLeftoverFigures(latex, placed) : composed ? withLeftoverFigures(latex, placed) : answerLatex(item, figures).trim();
  const problem = latexProblem(body);
  if (problem === null) return { latex: body, problems, accepted };
  problems.push(`o texto da página não compila (${problem})`);
  return { latex: safeBody(item, figures, base, problems), problems, accepted: 0 };
}

/**
 * A última reserva: o texto decodificado inteiro, escapado. Se nem ele passa nas travas, o que sai
 * é o texto sem os símbolos — nunca LaTeX que não compila.
 */
function safeBody(
  item: ScanItem,
  figures: readonly ScanItem[],
  base: () => { latex: string; placed: Set<string> },
  problems: string[],
): string {
  const { latex, placed } = base();
  const first = joinParts([latex, ...figures.filter((figure) => !placed.has(figure.key)).map(figureLatex)]);
  if (latexProblem(first) === null) return first;
  const plain = decodedFallback(item);
  if (latexProblem(plain) === null) {
    problems.push("a montagem da página também falhou: entrou o texto corrido");
    return joinParts([plain, ...figures.map(figureLatex)]);
  }
  problems.push("nem o texto corrido compila: a resolução ficou sem texto");
  return joinParts(figures.map(figureLatex));
}

/**
 * O LaTeX que o caminho de sempre montou (o do Solucionario, de dois níveis), com as mesmas travas:
 * se não compila, entra o texto da camada — o `latex` do perfil, ou o decodificado, escapado.
 */
export function guardedLatex(original: string, item: ScanItem, figures: readonly ScanItem[]): ResolutionBody {
  const problems: string[] = [];
  const raw = repairLatex(original);
  const problem = latexProblem(raw);
  if (problem === null) return { latex: raw, problems, accepted: item.mathResult === null ? 0 : 1 };
  problems.push(`o LaTeX não compila (${problem}); entrou o texto da página`);
  const own = item.latex !== null && item.latex.trim() !== "" && latexProblem(item.latex) === null ? item.latex.trim() : decodedFallback(item);
  const latex = latexProblem(own) === null ? joinParts([own, ...figures.map(figureLatex)]) : "";
  if (latex === "") problems.push("nem o texto da página compila: a resolução ficou sem texto");
  return { latex, problems, accepted: 0 };
}

/** As letras ("a", "b") que o texto decodificado mostra no começo de linha. */
export function lettersOfDecoded(item: Pick<ScanItem, "text">): ReadonlySet<string> {
  const letters = new Set<string>();
  item.text.split("\n").forEach((line, index) => {
    const body = index === 0 ? line.replace(/^\s*\d{1,4}\s?\.\s*/, "") : line;
    const found = /^\s*\(?([a-z])\)(?:\s|$)/.exec(body);
    if (found) letters.add(found[1]!);
  });
  return letters;
}
