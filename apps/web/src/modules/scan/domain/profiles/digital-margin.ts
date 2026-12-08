import type { DraftItem } from "../capture-profile";
import type { TextSpan } from "../page";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import type { Rect } from "./algebra-layout";

/**
 * A margem lateral dos livros de PDF digital (Stewart, Larson): a coluna estreita ao lado do texto, onde o livro põe o
 * destaque ("TEC Em Visual 2.1, você pode ver como o processo da Figura 3 funciona para funções adicionais."), a nota e o
 * lembrete. Cada nota é um item de corpo (`CONTENT`) com o título "Nota de margem", ligado à seção, e entra no corpo na
 * posição em que a página a imprime.
 *
 * As figuras e as tabelas da margem não passam por aqui: já saem como `FIGURE` e `tabular` (a leitura delas olha a página inteira).
 *
 * Como ligar a um perfil: os trechos que ficam fora da coluna do corpo (`aside`) vão a `marginClusters`; cada grupo é lido com o
 * motor de conta do livro e vira um `CONTENT` com `metadata.digitalMargin = 1`, chave de prefixo `MARGIN:` (que não desloca a
 * numeração dos parágrafos) e `title = MARGIN_TITLE`; o `placeFigures` o põe depois do último trecho que a precede na página.
 */

export const MARGIN_TITLE = "Nota de margem";

/** As linhas da margem coladas umas nas outras (até `gap` pt de uma linha de base à seguinte; a margem do Larson tem conta em destaque entre as linhas, 40), do mesmo lado da página. */
export function marginClusters(aside: readonly TextSpan[], gap = 15): TextSpan[][] {
  const sorted = [...aside].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const clusters: { side: number; spans: TextSpan[] }[] = [];
  for (const span of sorted) {
    const side = (span.x0 + span.x1) / 2 < 298 ? 0 : 1;
    const home = clusters.find((c) => c.side === side && span.baseline - Math.max(...c.spans.map((s) => s.baseline)) <= gap && span.x0 >= Math.min(...c.spans.map((s) => s.x0)) - 20 && span.x0 <= Math.max(...c.spans.map((s) => s.x1)) + 12);
    if (home) home.spans.push(span);
    else clusters.push({ side, spans: [span] });
  }
  return clusters.map((c) => c.spans);
}

/** A nota é prosa: a pontuação solta não precisa de modo matemático, e a etiqueta ("TEC") sai em negrito. */
export function marginLatex(latex: string): string {
  return latex
    .replace(/\$\s*([,.;:])\s*\$/g, "$1")
    .replace(/^\$(TEC|TI|PS|SCA)\$/, "\\textbf{$1}")
    .replace(/\s+([,.;:])/g, "$1");
}

/** A nota da margem como item `CONTENT` do corpo, com a região da própria nota (o recorte que a visão lê, se for preciso). */
export function marginContentDraft(input: {
  readonly key: string;
  readonly parentKey: string | null;
  readonly pageNumber: number;
  readonly page: { readonly width: number; readonly height: number };
  readonly rect: Rect;
  readonly plain: string;
  readonly latex: string | null;
  readonly needsMath: boolean;
  readonly metadata?: Readonly<Record<string, string | number>>;
}): DraftItem {
  const padded: Rect = { x0: input.rect.x0 - 3, y0: input.rect.y0 - 3, x1: input.rect.x1 + 3, y1: input.rect.y1 + 3 };
  return {
    key: input.key,
    parentKey: input.parentKey,
    kind: "CONTENT",
    originalLabel: null,
    number: null,
    title: MARGIN_TITLE,
    pageNumber: input.pageNumber,
    printedPage: null,
    regions: [{ pageNumber: input.pageNumber, box: toNormalizedBox(padded, input.page), role: "CONTINUATION" as const }],
    text: input.plain,
    latex: input.latex,
    needsMath: input.needsMath,
    confidence: 0,
    confidenceParts: { layout: input.needsMath ? 0.6 : 0.88, pattern: 0.8, continuity: 0.85 },
    evidence: ["nota da margem lateral, fora da coluna do texto", input.needsMath ? "a conta da nota não se explica: a visão lê o recorte" : "texto da camada e conta refeita pela geometria dos glifos"],
    metadata: { digitalMargin: 1, ...(input.metadata ?? {}) },
    lines: [],
  };
}

/**
 * Nota de verdade: prosa de pelo menos 20 letras que não seja legenda de figura ("... Figura 1.15", "FIGURA 3"), rótulo de
 * gráfico ou número solto, que a figura já carrega no recorte dela.
 */
export function isMarginNote(plain: string): boolean {
  const text = plain.replace(/\s+/g, " ").trim();
  if (text.replace(/[^\p{L}]/gu, "").length < 20) return false;
  if (/(^|\.\s*)(Figura|FIGURA|Figure)\s+[P\d][\d.]*\s*$/.test(text)) return false;
  return true;
}
