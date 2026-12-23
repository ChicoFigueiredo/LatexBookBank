import { areaOfBook } from "../domain/acervo";
import {
  failures,
  isDivergence,
  planNotebook,
  resultRows,
  storedResults,
  type ConferenceInput,
  type ItemSource,
  type NotebookPlan,
  type ResultRow,
} from "../domain/chapter-notebook";
import {
  buildPortrait,
  chapterSlug,
  mergeIndex,
  toRepositoryJson,
  type PortraitIndex,
} from "../domain/chapter-portrait";
import type { EngineProfile, EngineResult } from "../domain/engine";
import { buildItems, chapterName, chapterNumbers } from "../domain/item";
import { keepAcervoId, serializeNotebook, skeletonNotebook } from "../domain/notebook-file";
import { profileOf } from "../domain/numeric-convention";
import type { PublicationEntry } from "../domain/publications-file";
import type { LoadedPublication } from "./ports";

/**
 * O Notebook de Capítulo como os arquivos do PR no math-derive (seção 4.4 da integração), por
 * capítulo. Só lê: o que grava é quem chama.
 */

/** A porta do motor: a `conferirCelulas` do Math Derive, que também devolve o `.ipynb`. */
export interface NotebookEngine {
  version(): Promise<string>;
  run(input: ConferenceInput): Promise<{ readonly results: readonly EngineResult[]; readonly ipynb: string }>;
}

export interface NotebookStore {
  loadPublication(publicationId: string): Promise<LoadedPublication | null>;
  /** As células guardadas, por nó do livro. */
  loadSources(publicationId: string): Promise<ReadonlyMap<string, ItemSource>>;
}

export interface GenerateDeps {
  readonly store: NotebookStore;
  /** Sem motor, sai o esqueleto do notebook e o veredito é o que o banco guarda. */
  readonly engine: NotebookEngine | null;
  /** O que o repositório do Math Derive já tem (caminho relativo à raiz dele), ou `null`. */
  readonly readRepository?: (file: string) => Promise<string | null>;
  readonly now?: () => Date;
}

export interface GenerateOptions {
  readonly publicationId: string;
  readonly chapter?: number;
  readonly entry: PublicationEntry;
  readonly editor?: string;
  /** Células de fora do banco (transcrição em arquivo), por id de item. */
  readonly sourcesByItem?: ReadonlyMap<string, ItemSource>;
}

export interface ChapterSummary {
  readonly chapter: number;
  /** `false`: capítulo sem conta, sem notebook. */
  readonly generated: boolean;
  readonly textCells: number;
  readonly calcCells: number;
  readonly withoutFormula: readonly string[];
  readonly pending: readonly string[];
  readonly byVerdict: Readonly<Record<string, number>>;
  /** As divergências sem causa marcada: seguram o PR. */
  readonly uncaused: readonly string[];
  readonly motorCauses: readonly ResultRow[];
  readonly branch: string;
}

export interface GeneratedChapter {
  readonly summary: ChapterSummary;
  /** Caminho relativo à raiz do math-derive → conteúdo. */
  readonly files: ReadonlyMap<string, string>;
}

const PLUGIN_VERSION = "0.1.0";

export async function generateChapterNotebooks(deps: GenerateDeps, options: GenerateOptions): Promise<GeneratedChapter[]> {
  const publication = await deps.store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);
  const all = buildItems(publication.rows, options.chapter === undefined ? {} : { onlyChapter: options.chapter });
  if (all.length === 0) throw new Error("Nenhum item no capítulo pedido (sem seção, ou capítulo sem número)");

  let sources = await deps.store.loadSources(options.publicationId);
  const external = options.sourcesByItem;
  if (external) {
    sources = new Map(all.flatMap((b) => {
      const found = external.get(b.item.id);
      return found ? [[b.nodeId, found] as const] : [];
    }));
  }

  const { pasta } = options.entry;
  const [colecao, grupo] = pasta.split("/") as [string, string];
  const area = areaOfBook(colecao, grupo);
  const profile = (options.entry.perfil ?? profileOf(publication.convention)) as EngineProfile;
  const read = deps.readRepository ?? (async () => null);
  const now = (deps.now ?? (() => new Date()))();
  const day = now.toISOString().slice(0, 10).replaceAll("-", "");
  const engineVersion = deps.engine ? await deps.engine.version() : "sem motor";

  const indexPath = `livros/${pasta}/fonte/secoes/indice.json`;
  const previousIndexText = await read(indexPath);
  let index = previousIndexText === null ? null : (JSON.parse(previousIndexText) as PortraitIndex);

  const chapterIds = chapterNumbers(publication.rows);
  const out: GeneratedChapter[] = [];
  for (const chapter of [...new Set(all.map((b) => b.chapter))]) {
    const items = all.filter((b) => b.chapter === chapter);
    const portrait = buildPortrait(publication.rows, chapter, items);
    const chapterRow = publication.rows.find((row) => chapterIds.get(row.id) === chapter);
    const title = `${publication.title} — ${chapterRow ? chapterName(chapterRow) : `Capítulo ${chapter}`}`;
    const plan = planNotebook({ title, items, sources, convention: publication.convention });
    const slug = chapterSlug(chapter);
    const branch = `lbb/${pasta}/${slug}-${day}`;
    const base = {
      chapter,
      withoutFormula: plan.withoutFormula,
      pending: plan.pending,
      branch,
    };
    if (!plan.hasFormulas) {
      out.push({
        summary: { ...base, generated: false, textCells: 0, calcCells: 0, byVerdict: {}, uncaused: [], motorCauses: [] },
        files: new Map(),
      });
      continue;
    }

    const { rows, ipynb } = await runChapter(deps.engine, plan, {
      formato: 1,
      titulo: title,
      perfil: profile,
      ...(area !== undefined ? { area } : {}),
      ...(options.entry.letrasColadas ? { letras_coladas: options.entry.letrasColadas } : {}),
      celulas: plan.entries,
    });

    const notebookPath = `livros/${pasta}/${slug}.ipynb`;
    const run = `livros/${pasta}/rodadas/lbb-${day}-${slug}`;
    index = mergeIndex(index, publication.title, portrait.chapter);
    const files = new Map<string, string>(
      portrait.sections.map((s) => [`livros/${pasta}/fonte/secoes/${s.id}.json`, toRepositoryJson(s)]),
    );
    files.set(indexPath, toRepositoryJson(index));
    files.set(`${run}/transcricao.json`, toRepositoryJson(plan.transcription));
    files.set(`${run}/resultados.json`, toRepositoryJson(rows));
    files.set(`${run}/falhas.json`, toRepositoryJson(failures(rows)));
    files.set(
      `${run}/envio.json`,
      toRepositoryJson({
        formato: 1,
        publicacao: publication.id,
        livro: pasta,
        capitulo: chapter,
        motor: engineVersion,
        plugin: PLUGIN_VERSION,
        editor: options.editor ?? "latexbookbank",
        enviado_em: now.toISOString(),
        sem_formula: plan.withoutFormula,
      }),
    );
    files.set(notebookPath, keepAcervoId(ipynb, await read(notebookPath)));

    const byVerdict: Record<string, number> = {};
    for (const row of rows) byVerdict[row.veredito ?? "sem_veredito"] = (byVerdict[row.veredito ?? "sem_veredito"] ?? 0) + 1;
    const cells = (JSON.parse(ipynb) as { cells: { cell_type: string }[] }).cells;
    out.push({
      summary: {
        ...base,
        generated: true,
        textCells: cells.filter((c) => c.cell_type === "markdown").length,
        calcCells: cells.filter((c) => c.cell_type === "code").length,
        byVerdict,
        uncaused: rows.filter((r) => isDivergence(r, plan.reviews.get(r.chave))).map((r) => r.chave),
        motorCauses: rows.filter((r) => r.causa === "motor"),
      },
      files,
    });
  }
  return out;
}

async function runChapter(
  engine: NotebookEngine | null,
  plan: NotebookPlan,
  input: ConferenceInput,
): Promise<{ rows: ResultRow[]; ipynb: string }> {
  if (engine === null) {
    return {
      rows: resultRows(plan, storedResults(plan)),
      ipynb: serializeNotebook(skeletonNotebook(plan.entries, input.perfil)),
    };
  }
  const { results, ipynb } = await engine.run(input);
  return { rows: resultRows(plan, results), ipynb };
}
