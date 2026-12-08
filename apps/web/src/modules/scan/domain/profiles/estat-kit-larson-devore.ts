import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import type { DocLine, ScanDocument } from "../document";
import { renderEstat, vocabularyOf } from "../estat-render";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";

/**
 * O que os dois livros de Estatística (Larson e Farber, Devore) repartem: o PDF é digital, o motor genérico
 * (`structure.ts`) segue as linhas, e cada perfil diz o que abre cada coisa. Aqui ficam a limpeza das páginas, a
 * **chave estável** e o texto de cada item (`renderEstat`), que o motor genérico escreveria sem a letra de
 * variável em itálico, sem o índice e sem o expoente.
 *
 * ## A chave
 *
 * Não depende da página nem da ordem de leitura: é igual numa recaptura.
 *
 * | item            | chave                          | exemplo                  |
 * | --------------- | ------------------------------ | ------------------------ |
 * | capítulo        | `CHAPTER:<n>`                  | `CHAPTER:2`              |
 * | seção           | `SECTION:<cap.seção>`          | `SECTION:2.1`            |
 * | lista           | `GROUP:<código>`               | `GROUP:2.1`, `GROUP:2.R` |
 * | exercício       | `QUESTION:<código>:<número>`   | `QUESTION:2.1:5`         |
 * | exemplo         | `EXAMPLE:<cap.seção>:<n>`      | `EXAMPLE:2.1:3`          |
 * | resposta        | `ANSWER:<código>:<número>`     | `ANSWER:2.1:5`           |
 *
 * A letra da subquestão não entra na chave do perfil: ela nasce depois da aprovação (ADR 0012), e o nó filho do
 * exercício 5, parte (b), é "2.1-5 b)" no acervo — capítulo.seção, número e letra. O `<código>` é a seção
 * ("2.1"), ou a parte do capítulo: `R` (revisão), `T` (teste), `UA` (usos e abusos), `PR` (problemas), `ER`
 * (estatísticas reais), `RA` (revisão acumulada), `S` (exercícios suplementares, do Devore).
 */

export const stripPrefix = (fontName: string): string => fontName.replace(/^[A-Z]{6}\+/, "");

/** A página sem as linhas que não são do livro. */
export function withoutLines(pages: readonly PageModel[], drop: (line: TextLine, page: PageModel) => boolean): PageModel[] {
  return pages.map((page) => ({ ...page, lines: page.lines.filter((line) => !drop(line, page)) }));
}

/** A primeira página depois de `after` cuja linha maior que `min` bate com `pattern`. */
export function firstBigText(pages: readonly PageModel[], pattern: RegExp, min: number, after = 0): PageModel | undefined {
  return pages.find((page) => page.pageNumber > after && page.lines.some((line) => line.size >= min && pattern.test(line.text.trim())));
}

/** As zonas que pulam um trecho: `from` até a véspera da próxima. */
export function skipZone(label: string, page: PageModel | undefined): DocumentZone[] {
  return page ? [{ label, from: page.pageNumber, skip: true }] : [];
}

interface Walk {
  chapter: string;
  section: string;
}

/** Dá a chave estável e o texto de cada item; o código da lista (`2.1`, `2.R`…) vem do `number` do `EXERCISE_GROUP`. */
export function refineEstat(
  drafts: readonly DraftItem[],
  context: { readonly doc: ScanDocument },
  options: {
    readonly profileId: string;
    readonly visionItem: string;
    readonly visionText: string;
    /** Os traços desenhados da página: a barra do x̄ e o traço da fração. */
    readonly graphicsOf: (pageNumber: number) => readonly Graphic[];
  },
): DraftItem[] {
  const vocabulary = vocabularyOf(drafts.flatMap((draft) => draft.lines as readonly DocLine[]));
  const rekey = new Map<string, string>();
  const used = new Set<string>();
  const unique = (base: string): string => {
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    return key;
  };
  const walk: Walk = { chapter: "0", section: "0" };
  const ordinals = new Map<string, number>();
  const nextOrdinal = (scope: string): number => {
    const value = (ordinals.get(scope) ?? 0) + 1;
    ordinals.set(scope, value);
    return value;
  };
  const groupCode = new Map<string, string>();

  const keyed = drafts.map((draft): DraftItem => {
    let key: string;
    const number = draft.number ?? "";
    switch (draft.kind) {
      case "CHAPTER":
        walk.chapter = number;
        walk.section = number;
        key = `CHAPTER:${number}`;
        break;
      case "SECTION":
        walk.section = number;
        key = `SECTION:${number}`;
        break;
      case "EXERCISE_GROUP":
        groupCode.set(draft.key, number);
        key = `GROUP:${String(draft.metadata["exercise"] ?? number)}`;
        break;
      case "QUESTION": {
        const code = (draft.parentKey !== null ? groupCode.get(draft.parentKey) : undefined) ?? String(draft.metadata["exercise"] ?? "?");
        key = `QUESTION:${code}:${number}`;
        break;
      }
      case "EXAMPLE":
        key = `EXAMPLE:${walk.section}:${number}`;
        break;
      case "FIGURE":
        key = draft.key;
        break;
      default: {
        const scope = `${draft.kind}:${walk.section}`;
        key = `${scope}:${nextOrdinal(scope)}`;
      }
    }
    const next = unique(key);
    rekey.set(draft.key, next);
    return { ...draft, key: next };
  });

  return keyed.map((draft) => {
    const parentKey = draft.parentKey === null ? null : (rekey.get(draft.parentKey) ?? draft.parentKey);
    const withParent = { ...draft, parentKey };
    return renderDraft(withParent, options, context.doc, vocabulary);
  });
}

const TEXT_KINDS: ReadonlySet<ScanKind> = new Set(["CONTENT", "EXAMPLE", "NOTE", "QUESTION", "ITEM"]);

function renderDraft(
  draft: DraftItem,
  options: { readonly visionItem: string; readonly visionText: string; readonly graphicsOf: (pageNumber: number) => readonly Graphic[] },
  doc: ScanDocument,
  vocabulary: ReadonlySet<string>,
): DraftItem {
  if (!TEXT_KINDS.has(draft.kind) || draft.lines.length === 0) return draft;
  let lines = draft.lines as readonly DocLine[];
  // O exemplo: o rótulo "Exemplo" e o número ficam no nó; o texto começa depois deles, com o rótulo à frente.
  let prefix = "";
  if (draft.kind === "EXAMPLE") {
    const lead = lines.findIndex((line) => !/^(?:Exemplo|\d{1,2})$/.test(line.text.trim()));
    if (lead > 0) lines = lines.slice(lead);
    prefix = draft.originalLabel === null ? "" : `${draft.originalLabel} `;
  }
  const rendered = renderEstat(lines, options.graphicsOf, vocabulary);
  // O traço de fração que o motor viu, além do que o render viu: a conta empilhada.
  const needsMath = rendered.needsMath;
  const isItem = draft.kind === "QUESTION";
  return {
    ...draft,
    text: prefix + rendered.plain,
    latex: needsMath ? null : prefix + rendered.latex,
    needsMath,
    confidenceParts: needsMath ? { ...draft.confidenceParts, layout: Math.min(draft.confidenceParts["layout"] ?? 0.9, 0.7) } : draft.confidenceParts,
    evidence: needsMath ? [...draft.evidence, `visão: ${rendered.reasons.join("; ")}`] : [...draft.evidence, "texto da camada, com a variável, o índice e o expoente refeitos pela linha de base"],
    metadata: {
      ...draft.metadata,
      visionPrompt: isItem ? options.visionItem : options.visionText,
      digitalGuard: 1,
      // O texto que a camada deu fica de régua da trava, mesmo quando a visão o refaz.
      ...(needsMath ? { captureNeedsVision: 1 } : {}),
      ...(isItem ? { answerless: 1 } : {}),
    },
  };
}

/** Quanto do conjunto vai à visão: o relatório do ensaio. */
export function visionShare(drafts: readonly DraftItem[]): { total: number; vision: number } {
  const text = drafts.filter((d) => TEXT_KINDS.has(d.kind));
  return { total: text.length, vision: text.filter((d) => d.needsMath).length };
}

export type { CaptureProfile };
export { zoneOfPage };
