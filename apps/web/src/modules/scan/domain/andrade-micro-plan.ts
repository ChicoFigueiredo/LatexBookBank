/**
 * O plano da árvore do livro de Andrade (Microeconomia, exercícios resolvidos da ANPEC 1991-2003), calculado a partir das
 * questões que `montarLivro` leu, sem tocar em banco (ADR 0025).
 *
 * Capítulo (assunto) → "Prova de AAAA" → questão (enunciado comum) → item (0)–(4) como subquestão livre. A Resposta fica
 * vazia: o gabarito oficial é a única fonte (1991 e 1992 não tiveram gabarito divulgado). A solução do livro vai para a
 * Resolução (`solutionLatex`) do item, ou da questão quando o livro resolve a questão inteira; o "Falso." do começo fica no
 * texto. Gráficos e árvores são figuras recortadas da página (marca `[[figura:K]]` no texto, recorte na carga).
 */

import { tagKey } from "@modules/questions/domain/tag";

import { mdToLatex, type CapituloLido, type FiguraLida, type QuestaoLida } from "./andrade-micro";
import type { PageBox, PlannedFigure, PlannedTag } from "./anpec-prova-plan";
import { latexProblem } from "./latex-guard";

export const BANCA = "ANPEC";
export const MATERIA = "Microeconomia";
export const TAG_REVISAR = "captura-revisar";
export const TAG_RESOLUCAO_DO_LIVRO = "resolucao-do-livro";

export interface PlannedBookNode {
  readonly ref: string;
  readonly parent: string | null;
  readonly kind: "CHAPTER" | "QUESTION_GROUP" | "QUESTION";
  readonly title: string | null;
  readonly originalLabel: string | null;
  /** Só das questões. */
  readonly question: {
    readonly statementLatex: string;
    readonly solutionLatex: string;
    readonly year: number;
    readonly nickname: string;
  } | null;
  readonly tags: readonly PlannedTag[];
  readonly anchors: readonly PageBox[];
  /** Âncoras SOLUTION: as páginas do livro de onde veio a resolução. */
  readonly solutionAnchors: readonly PageBox[];
  readonly figures: readonly PlannedFigure[];
  readonly solutionFigures: readonly PlannedFigure[];
}

export interface PlanOptions {
  /** Tamanho das páginas em pontos; só a razão importa para a figura (largura útil). */
  readonly pageWidth?: number;
}

/** A região do texto numa página de A4 impressa (sem a marca d'água do alto nem o número do pé), em frações. */
const textBox = (pageNumber: number): PageBox => ({ pageNumber, x: 0.1, y: 0.07, width: 0.8, height: 0.86 });

/** A parte da largura da página que o texto ocupa. */
const TEXT_WIDTH_SHARE = 0.8;
/** Folga das caixas de figura, em milésimos da página. */
const MARGEM = 20;

function toFigures(list: readonly FiguraLida[], tight?: (figura: FiguraLida) => FiguraLida): PlannedFigure[] {
  return list.map((raw, at) => {
    const figure = tight ? tight(raw) : raw;
    const [a, b, c, d] = figure.caixa;
    const clamp = (v: number) => Math.min(1, Math.max(0, v / 1000));
    // A caixa lida a olho costuma cortar rótulos nas bordas: uma folga de 2% da página de cada lado.
    const x = clamp(Math.min(a, c) - MARGEM);
    const y = clamp(Math.min(b, d) - MARGEM);
    const width = clamp(Math.max(a, c) + MARGEM) - x;
    const height = clamp(Math.max(b, d) + MARGEM) - y;
    return {
      marker: `[[figura:${at + 1}]]`,
      pageNumber: figure.pagina,
      box: { x, y, width, height },
      widthFraction: Math.round(Math.min(1, width / TEXT_WIDTH_SHARE) * 100) / 100,
      caption: null,
      kind: "raster",
    };
  });
}

/** A figura sem caixa útil (a visão deu um retângulo vazio ou do tamanho da página) não vira recorte: o texto pede revisão. */
const usable = (figure: FiguraLida): boolean => {
  const [a, b, c, d] = figure.caixa;
  const w = Math.abs(c - a);
  const h = Math.abs(d - b);
  return w >= 30 && h >= 30 && !(w > 950 && h > 950);
};

export interface PlanInput {
  readonly capitulos: readonly CapituloLido[];
  /** Ajuste fino da caixa de uma figura (a caixa da visão encostada na tinta); sem ele, vale a caixa da visão. */
  readonly tight?: (figura: FiguraLida) => FiguraLida;
}

interface Converted {
  latex: string;
  figures: PlannedFigure[];
  problems: string[];
}

function convert(md: string, figs: readonly FiguraLida[], tight: PlanInput["tight"]): Converted {
  const good = figs.filter(usable);
  const problems: string[] = [];
  let text = md;
  if (good.length !== figs.length) {
    problems.push("figura-sem-caixa");
    // Renumera: as marcas das figuras sem caixa saem do texto.
    let next = 0;
    text = text.replace(/\[\[figura:(\d+)\]\]/g, (_w, n: string) => (usable(figs[Number(n) - 1]!) ? `[[figura:${++next}]]` : ""));
  }
  const latex = mdToLatex(text);
  const problem = latexProblem(latex.replace(/\[\[figura:\d+\]\]/g, ""));
  if (problem) problems.push(`latex: ${problem}`);
  return { latex, figures: toFigures(good, tight), problems };
}

const sourceTag = (ano: number): PlannedTag => ({ name: `${BANCA} ${ano}`, kind: "SOURCE" });
const subjectTag: PlannedTag = { name: MATERIA, kind: "SUBJECT" };

export function planAndradeMicro(input: PlanInput): readonly PlannedBookNode[] {
  const nodes: PlannedBookNode[] = [];
  for (const capitulo of input.capitulos) {
    const chapterRef = `cap:${capitulo.titulo}`;
    nodes.push({
      ref: chapterRef,
      parent: null,
      kind: "CHAPTER",
      title: capitulo.titulo,
      originalLabel: null,
      question: null,
      tags: [],
      anchors: [textBox(capitulo.pagina)],
      solutionAnchors: [],
      figures: [],
      solutionFigures: [],
    });
    let groupYear = 0;
    let groupRef = chapterRef;
    for (const q of capitulo.questoes) {
      if (q.ano !== groupYear) {
        groupYear = q.ano;
        groupRef = `${chapterRef}:${q.ano}`;
        nodes.push({
          ref: groupRef,
          parent: chapterRef,
          kind: "QUESTION_GROUP",
          title: `Prova de ${q.ano}`,
          originalLabel: `ANPEC/${q.ano}`,
          question: null,
          tags: [],
          anchors: [textBox(q.paginas[0]!)],
          solutionAnchors: [],
          figures: [],
          solutionFigures: [],
        });
      }
      nodes.push(...planQuestion(q, groupRef, input.tight));
    }
  }
  return nodes;
}

function planQuestion(q: QuestaoLida, parentRef: string, tight: PlanInput["tight"]): PlannedBookNode[] {
  const out: PlannedBookNode[] = [];
  const baseTags: PlannedTag[] = [sourceTag(q.ano), subjectTag];
  const review = (problems: readonly string[], extra: readonly string[] = []): PlannedTag[] =>
    problems.length > 0 || extra.length > 0 ? [{ name: TAG_REVISAR, kind: "CUSTOM" }] : [];
  const bookTag = (has: boolean): PlannedTag[] => (has ? [{ name: TAG_RESOLUCAO_DO_LIVRO, kind: "CUSTOM" }] : []);
  const ref = `q:${q.chave}`;

  const statement = convert(q.enunciado, q.figuras, tight);
  const solution = convert(q.solucao, q.solucaoFiguras, tight);
  out.push({
    ref,
    parent: parentRef,
    kind: "QUESTION",
    title: null,
    originalLabel: String(q.numero),
    question: {
      statementLatex: statement.latex,
      solutionLatex: solution.latex,
      year: q.ano,
      nickname: q.chave,
    },
    tags: [...baseTags, ...bookTag(solution.latex !== ""), ...review([...statement.problems, ...solution.problems], q.avisos)],
    anchors: q.paginas.map(textBox),
    solutionAnchors: solution.latex !== "" ? q.paginasSolucao.map(textBox) : [],
    figures: statement.figures,
    solutionFigures: solution.figures,
  });

  for (const item of q.itens) {
    const chave = `${q.chave}:${item.indice}`;
    const text = convert(item.texto, item.figuras, tight);
    const sol = convert(item.solucao, item.solucaoFiguras, tight);
    out.push({
      ref: `q:${chave}`,
      parent: ref,
      kind: "QUESTION",
      title: null,
      originalLabel: `(${item.indice})`,
      question: { statementLatex: text.latex, solutionLatex: sol.latex, year: q.ano, nickname: chave },
      tags: [...baseTags, ...bookTag(sol.latex !== ""), ...review([...text.problems, ...sol.problems], q.avisos.includes(`item-${item.indice}-sem-solucao`) ? ["sem-solucao"] : [])],
      anchors: q.paginas.map(textBox),
      solutionAnchors: sol.latex !== "" ? item.paginasSolucao.map(textBox) : [],
      figures: text.figures,
      solutionFigures: sol.figures,
    });
  }
  return out;
}

export interface AndradeCounts {
  readonly capitulos: number;
  readonly provas: number;
  readonly questoes: number;
  readonly subquestoes: number;
  readonly figuras: number;
  readonly resolucoes: number;
  readonly emRevisao: number;
}

export function countAndrade(nodes: readonly PlannedBookNode[]): AndradeCounts {
  const qs = nodes.filter((n) => n.question !== null);
  const parents = qs.filter((n) => n.parent !== null && nodes.find((p) => p.ref === n.parent)?.kind === "QUESTION_GROUP");
  const review = tagKey(TAG_REVISAR);
  return {
    capitulos: nodes.filter((n) => n.kind === "CHAPTER").length,
    provas: nodes.filter((n) => n.kind === "QUESTION_GROUP").length,
    questoes: parents.length,
    subquestoes: qs.length - parents.length,
    figuras: nodes.reduce((sum, n) => sum + n.figures.length + n.solutionFigures.length, 0),
    resolucoes: qs.filter((n) => (n.question?.solutionLatex ?? "") !== "").length,
    emRevisao: qs.filter((n) => n.tags.some((t) => tagKey(t.name) === review)).length,
  };
}
