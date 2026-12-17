/**
 * O plano da árvore de uma publicação de **prova ANPEC** (ADR 0025), calculado a partir da transcrição revisada
 * (`lbb-ensaios/anpec/provas/<ano>/transcricao.json`) e do gabarito, sem tocar em banco.
 *
 * Por que não passa pela aprovação do scan: a aprovação genérica decide as subquestões pelo texto do enunciado, divide
 * a Resposta por letra e não conhece banca, ano, prova nem item anulado. Na ANPEC cada item (0)–(4) é uma subquestão
 * **livre** com Resposta própria ("V", "F" ou "Anulado") vinda só do gabarito, a numérica não tem filhas e as cinco provas
 * repetem a numeração 1–10, o que a casaria por número com a questão errada. Aqui a regra é explícita e fica testada.
 *
 * - cada prova é um capítulo, na ordem oficial; a de Economia Brasileira tem as seções "Prova objetiva" e "Prova
 *   discursiva"; a de Estatística de 2022 tem as seções "Prova A" e "Prova B" (a prova de reserva, com gabarito próprio e
 *   chave `estatistica-b`); a tabela de apoio (a t de Student da Estatística) é uma seção de fim de capítulo;
 * - a questão-pai guarda o enunciado comum; o item `k` é a subquestão `a`–`e`, rótulo original `(k)`, `boundToParent`
 *   falso, com `board`, `year`, as tags (matéria, "ANPEC <ano>", `anulada`) e a chave em `nickname`;
 * - a chave é `ANPEC:<ano>:<prova>:<questão>` no pai e `…:<item>` na subquestão (ADR 0025).
 */

import { groupByChave, planResolution, type ResolutionPlan, type Resolucoes } from "./anpec-resolucoes";

export interface TranscricaoItem {
  readonly indice: number;
  readonly letra: string;
  readonly rotulo: string;
  readonly texto: string;
  /** "V", "F", "Anulado" ou "" (discursiva). */
  readonly resposta: string;
  readonly tags: readonly string[];
  /** A figura que é do item (a árvore do jogo no item (1), por exemplo); a marca `[[figura:K]]` vai no texto dele. */
  readonly figuras?: readonly TranscricaoFigura[];
}

/**
 * Uma figura do enunciado, recortada do PDF do ano (o gráfico, a curva, o esquema que o texto não diz).
 * `caixa` = `[x0, y0, x1, y1]` em **pontos**, com a origem no canto superior esquerdo da página (a mesma medida do
 * `pdftotext -bbox`). O enunciado marca onde ela entra com `[[figura:K]]` (K a partir de 1); sem marca, entra no fim.
 */
export interface TranscricaoFigura {
  readonly pagina: number;
  readonly caixa: readonly [number, number, number, number];
  readonly legenda?: string;
  /** `imagem` (padrão): PNG a 300 DPI; `vetor`: recorte do próprio PDF, quando o desenho é vetorial (ADR 0005). */
  readonly tipo?: "imagem" | "vetor";
}

export interface TranscricaoQuestao {
  readonly numero: number;
  /** `prova-a` e `prova-b` só existem em Estatística 2022; as duas provas repetem a numeração 1–15. */
  readonly secao: "objetiva" | "discursiva" | "prova-a" | "prova-b" | null;
  readonly prova: string;
  readonly chave: string;
  readonly paginas: readonly number[];
  readonly tipo: "vf" | "numerica" | "discursiva";
  readonly enunciado: string;
  readonly itens: readonly TranscricaoItem[];
  /** A Resposta da numérica ("30", "04" ou "Anulado"). */
  readonly resposta: string;
  readonly tags: readonly string[];
  readonly figuras?: readonly TranscricaoFigura[];
}

export interface TranscricaoAnexo {
  readonly titulo: string;
  readonly paginas: readonly number[];
  readonly latex: string;
}

export interface TranscricaoCapitulo {
  readonly ordem: number;
  readonly prova: string;
  readonly slug: string;
  readonly paginas: readonly [number, number];
  readonly questoes: readonly TranscricaoQuestao[];
  readonly anexos: readonly TranscricaoAnexo[];
}

export interface Transcricao {
  readonly ano: number;
  readonly banca: string;
  /** Exame sem gabarito (1990): todas as Respostas ficam vazias e os itens são contados pelo impresso. */
  readonly semGabarito?: boolean;
  readonly capitulos: readonly TranscricaoCapitulo[];
}

/** Uma região de uma página do PDF, em frações da página (0 a 1). */
export interface PageBox {
  readonly pageNumber: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlannedTag {
  readonly name: string;
  readonly kind: "SUBJECT" | "SOURCE" | "CUSTOM";
}

export interface PlannedQuestionData {
  readonly statementLatex: string;
  readonly answerLatex: string;
  /** A Resolução copiada dos livros (ADR 0025), vazia quando nenhum livro resolve o nó. */
  readonly solutionLatex: string;
  readonly boundToParent: false;
  readonly board: string;
  readonly year: number;
  readonly nickname: string;
}

/** Uma figura a recortar do PDF e pôr no enunciado da questão (no lugar do `marker`). */
export interface PlannedFigure {
  /** O trecho do enunciado que a figura substitui: `[[figura:K]]`. */
  readonly marker: string;
  readonly pageNumber: number;
  /** A caixa em frações da página (origem no canto superior esquerdo). */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** A fração da largura útil da página que o desenho ocupa — vira a largura no `\includegraphics`. */
  readonly widthFraction: number;
  readonly caption: string | null;
  readonly kind: "vector" | "raster";
}

export interface PlannedAnpecNode {
  /** Identifica o nó dentro do plano; `parent` aponta para o `ref` do pai. */
  readonly ref: string;
  readonly parent: string | null;
  readonly kind: "CHAPTER" | "SECTION" | "QUESTION";
  readonly title: string | null;
  readonly originalLabel: string | null;
  readonly bodyLatex: string | null;
  readonly question: PlannedQuestionData | null;
  readonly tags: readonly PlannedTag[];
  /** A chave `ANPEC:…` (só das questões). */
  readonly chave: string | null;
  readonly anchors: readonly PageBox[];
  /** As figuras do enunciado (da questão-pai ou do item), na ordem em que o texto as cita. */
  readonly figures: readonly PlannedFigure[];
  /** O que os livros dão ao nó: âncoras `SOLUTION`, figuras citadas e os motivos de revisão. Vazio fora das questões. */
  readonly resolution: ResolutionPlan;
}

const SECTION_TITLES: Readonly<Record<"objetiva" | "discursiva" | "prova-a" | "prova-b", string>> = {
  objetiva: "Prova objetiva",
  discursiva: "Prova discursiva",
  "prova-a": "Prova A",
  "prova-b": "Prova B",
};

/** O texto da página inteira, quando a região não foi medida. */
const WHOLE_PAGE = (pageNumber: number): PageBox => ({ pageNumber, x: 0.05, y: 0.04, width: 0.9, height: 0.9 });

export interface PlanOptions {
  /** As resoluções copiadas dos livros (`provas/<ano>/resolucoes.json`); sem elas, as questões saem sem Resolução. */
  readonly resolucoes?: Resolucoes | null;
  /** A região do texto de cada página do PDF (medida pelo script); sem ela, a página inteira. */
  readonly boxes?: ReadonlyMap<number, PageBox>;
  /** O tamanho de cada página em pontos: sem ele não há como normalizar a caixa de uma figura. */
  readonly pageSizes?: ReadonlyMap<number, { readonly width: number; readonly height: number }>;
}

/** A marca do lugar da figura K no enunciado. */
export const figureMarker = (index: number): string => `[[figura:${index}]]`;

/** A parte da largura da página que o texto ocupa (margens de cada lado): a base da `widthFraction`. */
const TEXT_WIDTH_SHARE = 0.8;

/**
 * Troca cada `[[figura:K]]` do enunciado pelo LaTeX da figura K (que só existe depois do recorte gravado).
 * Falha se uma marca ficou sem figura ou uma figura sem marca: o enunciado nunca sai com `[[figura:…]]` à mostra.
 */
export function placeFigures(statement: string, latexOfFigure: readonly string[]): string {
  let out = statement;
  latexOfFigure.forEach((latex, at) => {
    const marker = figureMarker(at + 1);
    if (!out.includes(marker)) throw new Error(`O enunciado não tem a marca ${marker}.`);
    out = out.split(marker).join(latex);
  });
  const left = /\[\[figura:\d+\]\]/.exec(out);
  if (left) throw new Error(`Marca ${left[0]} sem figura correspondente.`);
  return out;
}

function planFigures(
  questao: { readonly chave: string; readonly figuras?: readonly TranscricaoFigura[] },
  text: string,
  options: PlanOptions,
): { statement: string; figures: PlannedFigure[] } {
  const list = questao.figuras ?? [];
  let statement = text;
  const figures = list.map((figura, at): PlannedFigure => {
    const size = options.pageSizes?.get(figura.pagina);
    if (!size) throw new Error(`${questao.chave}: sem o tamanho da página ${figura.pagina}; não dá para normalizar a figura.`);
    const [x0, y0, x1, y1] = figura.caixa;
    const slack = 1; // um ponto de folga para a medida do PDF
    if (!(x1 > x0 && y1 > y0) || x0 < -slack || y0 < -slack || x1 > size.width + slack || y1 > size.height + slack) {
      throw new Error(`${questao.chave}: caixa da figura ${at + 1} inválida (${figura.caixa.join(", ")}) numa página de ${size.width}x${size.height} pt.`);
    }
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const x = clamp(x0 / size.width);
    const y = clamp(y0 / size.height);
    const marker = figureMarker(at + 1);
    if (!statement.includes(marker)) statement = `${statement}\n\n${marker}`;
    return {
      marker,
      pageNumber: figura.pagina,
      box: { x, y, width: clamp(x1 / size.width) - x, height: clamp(y1 / size.height) - y },
      widthFraction: Math.round(Math.min(1, (x1 - x0) / (size.width * TEXT_WIDTH_SHARE)) * 100) / 100,
      caption: figura.legenda?.trim() ? figura.legenda.trim() : null,
      kind: figura.tipo === "vetor" ? "vector" : "raster",
    };
  });
  return { statement, figures };
}

const answerOf = (value: string): string => value.trim();

const NO_RESOLUTION: ResolutionPlan = planResolution([], { isItem: false, answer: "", acceptsBookAnswer: false });

export function planAnpecProva(transcricao: Transcricao, options: PlanOptions = {}): readonly PlannedAnpecNode[] {
  const nodes: PlannedAnpecNode[] = [];
  const boxOf = (page: number): PageBox => options.boxes?.get(page) ?? WHOLE_PAGE(page);
  const source: PlannedTag = { name: `${transcricao.banca} ${transcricao.ano}`, kind: "SOURCE" };
  const copied = groupByChave(options.resolucoes ?? null);
  const customTags = (names: readonly string[]): PlannedTag[] => names.map((name): PlannedTag => ({ name, kind: "CUSTOM" }));

  for (const capitulo of transcricao.capitulos) {
    const chapterRef = `cap:${capitulo.slug}`;
    nodes.push({
      ref: chapterRef,
      parent: null,
      kind: "CHAPTER",
      title: capitulo.prova,
      originalLabel: null,
      bodyLatex: null,
      question: null,
      tags: [],
      chave: null,
      anchors: [boxOf(capitulo.paginas[0])],
      figures: [],
      resolution: NO_RESOLUTION,
    });

    const subject: PlannedTag = { name: capitulo.prova, kind: "SUBJECT" };
    const sections = new Map<string, string>();
    const containerOf = (secao: TranscricaoQuestao["secao"]): string => {
      if (secao === null) return chapterRef;
      const known = sections.get(secao);
      if (known !== undefined) return known;
      const ref = `${chapterRef}:${secao}`;
      const first = capitulo.questoes.find((q) => q.secao === secao);
      nodes.push({
        ref,
        parent: chapterRef,
        kind: "SECTION",
        title: SECTION_TITLES[secao],
        originalLabel: null,
        bodyLatex: null,
        question: null,
        tags: [],
        chave: null,
        anchors: first ? [boxOf(first.paginas[0]!)] : [],
        figures: [],
        resolution: NO_RESOLUTION,
      });
      sections.set(secao, ref);
      return ref;
    };

    for (const questao of capitulo.questoes) {
      const parent = containerOf(questao.secao);
      const ref = `q:${questao.chave}`;
      const tags = [source, subject, ...questao.tags.map((name): PlannedTag => ({ name, kind: "CUSTOM" }))];
      const { statement, figures } = planFigures(questao, questao.enunciado, options);
      const parentResolution = planResolution(copied.get(questao.chave) ?? [], { isItem: false, answer: "", acceptsBookAnswer: false });
      nodes.push({
        ref,
        parent,
        kind: "QUESTION",
        title: null,
        originalLabel: String(questao.numero),
        bodyLatex: null,
        question: {
          statementLatex: statement,
          answerLatex: questao.tipo === "numerica" ? answerOf(questao.resposta) : "",
          solutionLatex: parentResolution.solutionLatex,
          boundToParent: false,
          board: transcricao.banca,
          year: transcricao.ano,
          nickname: questao.chave,
        },
        tags: [...tags, ...customTags(parentResolution.tags)],
        chave: questao.chave,
        anchors: questao.paginas.map(boxOf),
        figures,
        resolution: parentResolution,
      });

      for (const item of questao.itens) {
        const chave = `${questao.chave}:${item.indice}`;
        const itemFigures = planFigures({ chave, figuras: item.figuras ?? [] }, item.texto, options);
        const resolution = planResolution(copied.get(chave) ?? [], { isItem: true, answer: answerOf(item.resposta), acceptsBookAnswer: questao.tipo === "vf" });
        nodes.push({
          ref: `q:${chave}`,
          parent: ref,
          kind: "QUESTION",
          title: null,
          originalLabel: item.rotulo,
          bodyLatex: null,
          question: {
            statementLatex: itemFigures.statement,
            answerLatex: resolution.bookAnswer ?? answerOf(item.resposta),
            solutionLatex: resolution.solutionLatex,
            boundToParent: false,
            board: transcricao.banca,
            year: transcricao.ano,
            nickname: chave,
          },
          tags: [source, subject, ...customTags(item.tags), ...customTags(resolution.tags)],
          chave,
          anchors: questao.paginas.map(boxOf),
          figures: itemFigures.figures,
          resolution,
        });
      }
    }

    for (const [at, anexo] of capitulo.anexos.entries()) {
      nodes.push({
        ref: `${chapterRef}:anexo:${at + 1}:p${anexo.paginas[0]}`,
        parent: chapterRef,
        kind: "SECTION",
        title: anexo.titulo,
        originalLabel: null,
        bodyLatex: anexo.latex,
        question: null,
        tags: [],
        chave: null,
        anchors: anexo.paginas.map(boxOf),
        figures: [],
        resolution: NO_RESOLUTION,
      });
    }
  }
  return nodes;
}

/** Contagens por prova, para o relatório e a conferência com o gabarito. */
export interface ProvaCounts {
  readonly prova: string;
  readonly questoes: number;
  readonly subquestoes: number;
  readonly numericas: number;
  readonly anuladas: number;
  readonly respostasPreenchidas: number;
  readonly semResposta: number;
}

export function countProvas(transcricao: Transcricao): readonly ProvaCounts[] {
  return transcricao.capitulos.map((capitulo) => {
    const objetivas = capitulo.questoes.filter((q) => q.tipo !== "discursiva");
    const itens = objetivas.flatMap((q) => q.itens);
    const numericas = objetivas.filter((q) => q.tipo === "numerica");
    const anuladas = itens.filter((i) => i.resposta === "Anulado").length + numericas.filter((q) => q.resposta === "Anulado").length;
    const preenchidas = itens.filter((i) => i.resposta !== "").length + numericas.filter((q) => q.resposta !== "").length;
    return {
      prova: capitulo.prova,
      questoes: capitulo.questoes.length,
      subquestoes: capitulo.questoes.reduce((sum, q) => sum + q.itens.length, 0),
      numericas: numericas.length,
      anuladas,
      respostasPreenchidas: preenchidas,
      semResposta: itens.length + numericas.length - preenchidas,
    };
  });
}
