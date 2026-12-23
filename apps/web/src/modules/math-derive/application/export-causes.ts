import { isCalc, type MathCell } from "../domain/cell";
import { chapterOfKey, chapterSample, needsCause } from "../domain/cause-proposal";
import { buildItems, type BuiltItem, type TreeRow } from "../domain/item";
import type { CauseCell, CauseStore, PageCrops, PageImage } from "./cause-ports";

/**
 * As duas listas que saem para olhar com o livro aberto (ADR 0027): as **divergências** sem causa,
 * para o ajudante propor, e a **amostra** de 5% das Conferidas de cada capítulo, para o dono
 * confirmar. Mesmo formato; só lê o banco.
 */

export interface ExportedCell {
  readonly chaveCelula: string;
  readonly capitulo: number;
  readonly item: BuiltItem["item"];
  /** Os campos da questão no acervo, que a correção de captura reescreve. `null` na teoria. */
  readonly questao: { readonly enunciado: string; readonly resposta: string; readonly solucao: string } | null;
  readonly celula: MathCell;
  readonly motor: { readonly unicode: string | null; readonly latex: string | null; readonly esperado: unknown };
  readonly saida: string | null;
  readonly saidaLatex: string | null;
  readonly veredito: string | null;
  readonly comparacao: string | null;
  readonly notas: readonly string[];
  readonly sugestao: string | null;
  /** Caminhos dos PNG, relativos à pasta da exportação. */
  readonly paginas: readonly string[];
}

export interface CauseExport {
  readonly publicationTitle: string;
  readonly cells: readonly ExportedCell[];
  readonly images: readonly PageImage[];
  /** Células cujo item mudou depois da Conferência: ficam de fora, até conferir de novo. */
  readonly stale: readonly string[];
  readonly withoutPage: readonly string[];
}

export interface ExportCausesOptions {
  readonly publicationId: string;
  readonly chapter?: number;
  readonly selection: "divergencias" | "amostra";
  readonly onProgress?: (message: string) => void;
}

function select(cells: readonly CauseCell[], options: ExportCausesOptions): CauseCell[] {
  if (options.selection === "divergencias") return cells.filter((cell) =>
    needsCause({ ...cell, proposed: cell.proposal !== null, output: cell.unicodeOutput, suspected: cell.suspicion !== null }),
  );
  const byChapter = new Map<number, CauseCell[]>();
  for (const cell of cells) {
    const chapter = chapterOfKey(cell.chave);
    if (chapter === null) continue;
    byChapter.set(chapter, [...(byChapter.get(chapter) ?? []), cell]);
  }
  return [...byChapter].flatMap(([chapter, list]) => {
    const drawn = new Set(chapterSample(options.publicationId, chapter, list));
    // As já confirmadas não saem de novo.
    return list.filter((cell) => drawn.has(cell) && cell.level === "CONFERIDA");
  });
}

export const questionFieldsOf = (row: TreeRow | undefined): ExportedCell["questao"] =>
  row?.question
    ? { enunciado: row.question.statementLatex, resposta: row.question.answerLatex, solucao: row.question.solutionLatex }
    : null;

export async function exportCauses(
  deps: { readonly store: CauseStore; readonly crops: PageCrops },
  options: ExportCausesOptions,
): Promise<CauseExport> {
  const publication = await deps.store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);
  const items = new Map(
    buildItems(publication.rows, options.chapter === undefined ? {} : { onlyChapter: options.chapter }).map((b) => [b.nodeId, b]),
  );
  const rows = new Map(publication.rows.map((row) => [row.id, row]));
  const selected = select(await deps.store.loadCells(options.publicationId, options.chapter), options);

  const cells: ExportedCell[] = [];
  const images = new Map<string, PageImage>();
  const pagesByNode = new Map<string, readonly string[]>();
  const stale: string[] = [];
  const withoutPage: string[] = [];
  for (const source of selected) {
    const built = items.get(source.nodeId);
    if (built === undefined || built.item.hash !== source.itemHash) {
      stale.push(source.chave);
      continue;
    }
    let pages = pagesByNode.get(source.nodeId);
    if (pages === undefined) {
      const found = await deps.crops.cropsOf(source.nodeId);
      for (const image of found) images.set(image.name, image);
      pages = found.map((image) => image.name);
      pagesByNode.set(source.nodeId, pages);
      if (pagesByNode.size % 20 === 0) options.onProgress?.(`${pagesByNode.size} itens recortados`);
    }
    if (pages.length === 0) withoutPage.push(source.chave);
    const celula = JSON.parse(source.cellJson) as MathCell;
    cells.push({
      chaveCelula: source.chave,
      capitulo: built.chapter,
      item: built.item,
      questao: questionFieldsOf(rows.get(source.nodeId)),
      celula,
      motor: {
        unicode: source.engineUnicode ?? (isCalc(celula) ? celula.unicode : null),
        latex: source.engineLatex ?? (isCalc(celula) ? celula.latex : null),
        esperado: source.expectedJson ? JSON.parse(source.expectedJson) : null,
      },
      saida: source.unicodeOutput,
      saidaLatex: source.latexOutput,
      veredito: source.verdict,
      comparacao: source.comparison,
      notas: source.notes,
      sugestao: source.suggestedCause,
      paginas: pages,
    });
  }
  return { publicationTitle: publication.title, cells, images: [...images.values()], stale, withoutPage };
}
