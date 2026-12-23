import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { AVILA_LAYOUT, coveredRegions, pageMap, regionOf, textInBox, type AvilaLayout, type LayoutList } from "./avila-calculo-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-avila-calculo-v1` — *Cálculo das funções de uma variável*, vol. 1 (Geraldo Ávila, LTC), PDF só imagem reconhecido pelo OCR (ocrmypdf, português).
 *
 * Onze capítulos com listas "Exercícios" no fim das seções ("1.2", "7.4", "11.10"), cada uma com o seu bloco "Respostas, sugestões e soluções" logo depois
 * (o perfil `book-avila-calculo-respostas-v1`). Os exercícios são numerados dentro da seção; as instruções ("Nos Exercícios 4 a 21, calcule…") vêm em corpo menor
 * entre as linhas e valem para um intervalo de números.
 *
 * **A chave estável**: `CHAPTER:<n>`, `GROUP:<capítulo.seção>`, `QUESTION:<capítulo.seção>:<número>`, e `<exercício>:F<k>` para a figura. A estrutura vem da planta
 * de página (`avila-calculo-layout.ts`), e cada exercício vai inteiro à visão (a camada acerta as palavras, não a matemática): a região do exercício é a primeira
 * (e a continuação na página seguinte, quando há); a **instrução** que vale para ele vai por último (`metadata.instructionRegions`), e a leitura dela entra na
 * frente do enunciado ("N. <instrução> <enunciado>").
 */

export const CONTAINS: Readonly<Record<string, readonly string[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["EXERCISE_GROUP"],
  EXERCISE_GROUP: ["EXERCISE"],
  EXERCISE: ["FIGURE"],
};

function chapterItem(chapter: (typeof AVILA_LAYOUT.chapters)[number], page: PageModel): DraftItem {
  return {
    key: `CHAPTER:${chapter.n}`,
    parentKey: null,
    kind: "CHAPTER",
    originalLabel: `Capítulo ${chapter.n}`,
    number: String(chapter.n),
    title: chapter.title === "" ? null : chapter.title,
    pageNumber: chapter.page,
    printedPage: null,
    regions: [regionOf(page, { page: chapter.page, box: chapter.box }, "PRIMARY")],
    text: `Capítulo ${chapter.n}${chapter.title === "" ? "" : ` ${chapter.title}`}`,
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: { pattern: 0.95, layout: 0.9 },
    evidence: [`"Capítulo ${chapter.n}" no alto da página de abertura`],
    metadata: { layout: 1 },
    lines: [],
  };
}

function listItems(list: LayoutList, pages: ReadonlyMap<number, PageModel>, chapters: ReadonlySet<number>): DraftItem[] {
  const covered = list.exercises.filter((exercise) => coveredRegions(exercise.regions, pages) !== null);
  if (covered.length === 0) return [];
  // A execução em lotes de páginas pode começar no meio da lista: o título dela fica onde o lote tem página, e a chave não muda.
  const headPage = pages.has(list.heading.page) ? list.heading.page : covered[0]!.regions[0]!.page;
  const heading = pages.get(headPage)!;
  const headY = pages.has(list.heading.page) ? list.heading.y : covered[0]!.regions[0]!.box[1];
  const groupKey = `GROUP:${list.section}`;
  const out: DraftItem[] = [
    {
      key: groupKey,
      // A execução em lotes de páginas pode não ter a abertura do capítulo: o grupo fica na raiz, e a chave não muda.
      parentKey: chapters.has(list.chapter) ? `CHAPTER:${list.chapter}` : null,
      kind: "EXERCISE_GROUP",
      originalLabel: list.section,
      number: list.section,
      title: `Exercícios ${list.section}`,
      pageNumber: headPage,
      printedPage: null,
      regions: [regionOf(heading, { page: headPage, box: [30, headY - 2, heading.width - 30, headY + 14] }, "PRIMARY")],
      text: `Exercícios ${list.section}`,
      latex: null,
      needsMath: false,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: 0.85 },
      evidence: [`lista "Exercícios" da seção ${list.section}`],
      metadata: { layout: 1 },
      lines: [],
    },
  ];
  for (const exercise of list.exercises) {
    const regions = coveredRegions(exercise.regions, pages);
    if (regions === null) continue;
    const instruction = exercise.instr === null ? null : (list.instructions[exercise.instr] ?? null);
    const instructionRegion = instruction !== null && pages.has(instruction.page) ? instruction : null;
    const key = `QUESTION:${list.section}:${exercise.n}`;
    const text = regions.map((region) => textInBox(pages.get(region.page)!, region.box)).join("\n");
    out.push({
      key,
      parentKey: groupKey,
      kind: "EXERCISE",
      originalLabel: `${exercise.n}.`,
      number: String(exercise.n),
      title: null,
      pageNumber: regions[0]!.page,
      printedPage: null,
      regions: [
        ...regions.map((region, at) => regionOf(pages.get(region.page)!, region, at === 0 ? "PRIMARY" : "CONTINUATION")),
        ...(instructionRegion === null ? [] : [regionOf(pages.get(instructionRegion.page)!, instructionRegion, "CONTINUATION")]),
      ],
      text,
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: exercise.mark === exercise.n ? 0.95 : 0.8, layout: 0.85, continuity: 0.9 },
      evidence: [`exercício ${list.section}.${exercise.n} da planta de página${exercise.mark === exercise.n ? ", com o número lido pelo OCR" : ""}`],
      metadata: {
        printed: String(exercise.n),
        visionPrompt: "avila-item",
        // O recorte de um exercício é pequeno (uma fórmula de 12 pt): a 300 dpi o limite com o índice embaixo e o expoente ficam legíveis.
        visionDpi: 300,
        // A instrução entra pela leitura do recorte dela; em `metadata.instruction` iria de novo na frente, com o texto ruim do OCR.
        ...(instructionRegion === null ? {} : { instructionRegions: 1 }),
        // "…de duas maneiras: a) … b) …" é da instrução do grupo, no meio da frase: só a letra que abre linha é item do exercício.
        ...(instruction !== null && /\b[a-c]\)/.test(instruction.layer) ? { stemOnly: 1 } : {}),
        visionReasons: ["toda a lista vai à visão (enunciado de conta)"],
      },
      lines: [],
    });
    list.figures
      .filter((figure) => figure.exercise === exercise.n && pages.has(figure.page))
      .forEach((figure, at) => {
        out.push({
          key: `${key}:F${at + 1}`,
          parentKey: key,
          kind: "FIGURE",
          originalLabel: null,
          number: null,
          title: null,
          pageNumber: figure.page,
          printedPage: null,
          regions: [regionOf(pages.get(figure.page)!, figure, "ILLUSTRATION")],
          text: "",
          latex: null,
          needsMath: false,
          confidence: 0,
          confidenceParts: { layout: 0.85, pattern: 0.8 },
          evidence: ["figura na lista de exercícios: fica como figura recortada, nunca como descrição"],
          metadata: { layout: 1 },
          lines: [],
        });
      });
  }
  return out;
}

/** Os itens da lista a partir de uma planta: serve aos volumes do Ávila (o vol. 3 usa a planta dele). */
export function avilaItems(layout: AvilaLayout, pages: readonly PageModel[]): DraftItem[] {
  const byNumber = pageMap(pages);
  const chapters = new Set<number>();
  const items: DraftItem[] = [];
  for (const chapter of layout.chapters) {
    const page = byNumber.get(chapter.page);
    if (page === undefined) continue;
    chapters.add(chapter.n);
    items.push(chapterItem(chapter, page));
  }
  for (const list of layout.lists) items.push(...listItems(list, byNumber, chapters));
  return items;
}

export const avilaAbertura = (page: PageModel, list: LayoutList): boolean =>
  page.pageNumber === list.heading.page && page.lines.some((line) => /^Exerc[ií]cios\.?$/.test(line.text.trim()) && Math.abs(line.y0 - list.heading.y) <= 16);

export const bookAvilaCalculoV1: CaptureProfile = {
  id: "book-avila-calculo-v1",
  version: 1,
  label: "Ávila — Cálculo das funções de uma variável, vol. 1",
  documentKind: "BOOK",
  description:
    'Cálculo (Geraldo Ávila, vol. 1), só imagem, reconhecido pelo OCR: capítulos, a lista "Exercícios" de cada seção e os exercícios numerados dentro dela, com a instrução do intervalo e a figura; cada exercício vai à visão. As respostas são o perfil `book-avila-calculo-respostas-v1`.',
  kinds: ["CHAPTER", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.8 },

  score(sample) {
    const found = sample.filter((page) => AVILA_LAYOUT.lists.some((list) => avilaAbertura(page, list))).length;
    const title = sample.some((page) => page.pageNumber <= 3 && page.lines.some((line) => /Geraldo\s+[ÁA]vila/i.test(line.text)));
    const score = found > 0 ? Math.min(1, 0.5 + 0.25 * found) : title ? 0.4 : 0;
    return { score, evidence: `${found} aberturas de lista "Exercícios" na planta${title ? ", o título de Geraldo Ávila" : ""} em ${Math.max(1, sample.length)} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  buildItems: (pages) => avilaItems(AVILA_LAYOUT, pages),

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é o Cálculo vol. 1 de Geraldo Ávila: capítulos, listas "Exercícios" por seção ("4.2") com os exercícios numerados dentro da seção.'),
};
