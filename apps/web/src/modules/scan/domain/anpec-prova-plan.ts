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

export interface TranscricaoItem {
  readonly indice: number;
  readonly letra: string;
  readonly rotulo: string;
  readonly texto: string;
  /** "V", "F", "Anulado" ou "" (discursiva). */
  readonly resposta: string;
  readonly tags: readonly string[];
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
  readonly boundToParent: false;
  readonly board: string;
  readonly year: number;
  readonly nickname: string;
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
  /** A região do texto de cada página do PDF (medida pelo script); sem ela, a página inteira. */
  readonly boxes?: ReadonlyMap<number, PageBox>;
}

const answerOf = (value: string): string => value.trim();

export function planAnpecProva(transcricao: Transcricao, options: PlanOptions = {}): readonly PlannedAnpecNode[] {
  const nodes: PlannedAnpecNode[] = [];
  const boxOf = (page: number): PageBox => options.boxes?.get(page) ?? WHOLE_PAGE(page);
  const source: PlannedTag = { name: `${transcricao.banca} ${transcricao.ano}`, kind: "SOURCE" };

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
      });
      sections.set(secao, ref);
      return ref;
    };

    for (const questao of capitulo.questoes) {
      const parent = containerOf(questao.secao);
      const ref = `q:${questao.chave}`;
      const tags = [source, subject, ...questao.tags.map((name): PlannedTag => ({ name, kind: "CUSTOM" }))];
      nodes.push({
        ref,
        parent,
        kind: "QUESTION",
        title: null,
        originalLabel: String(questao.numero),
        bodyLatex: null,
        question: {
          statementLatex: questao.enunciado,
          answerLatex: questao.tipo === "numerica" ? answerOf(questao.resposta) : "",
          boundToParent: false,
          board: transcricao.banca,
          year: transcricao.ano,
          nickname: questao.chave,
        },
        tags,
        chave: questao.chave,
        anchors: questao.paginas.map(boxOf),
      });

      for (const item of questao.itens) {
        const chave = `${questao.chave}:${item.indice}`;
        nodes.push({
          ref: `q:${chave}`,
          parent: ref,
          kind: "QUESTION",
          title: null,
          originalLabel: item.rotulo,
          bodyLatex: null,
          question: {
            statementLatex: item.texto,
            answerLatex: answerOf(item.resposta),
            boundToParent: false,
            board: transcricao.banca,
            year: transcricao.ano,
            nickname: chave,
          },
          tags: [source, subject, ...item.tags.map((name): PlannedTag => ({ name, kind: "CUSTOM" }))],
          chave,
          anchors: questao.paginas.map(boxOf),
        });
      }
    }

    for (const anexo of capitulo.anexos) {
      nodes.push({
        ref: `${chapterRef}:anexo:${anexo.paginas[0]}`,
        parent: chapterRef,
        kind: "SECTION",
        title: anexo.titulo,
        originalLabel: null,
        bodyLatex: anexo.latex,
        question: null,
        tags: [],
        chave: null,
        anchors: anexo.paginas.map(boxOf),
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
