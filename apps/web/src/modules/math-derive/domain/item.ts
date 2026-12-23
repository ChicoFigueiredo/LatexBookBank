import { createHash } from "node:crypto";

/**
 * O item da Conferência do Math Derive (formato 2.2 da proposta do Math Derive): o trecho de teoria
 * ou a questão — a alínea, com o enunciado e a resposta da questão-pai — que a IA lê para montar as
 * células. A regra de numeração e do hash é a do `fatiar.py` do Math Derive, que é quem consome o
 * item: mudar o `id` aqui desencontra o LBB do notebook de lá.
 */

export type ItemKind = "teoria" | "exercicio";

export interface MathItem {
  /** `capNN-sRR.e<num><letra>` · `.t<rótulo>` · `.x<exemplo>` · `.intro`. */
  readonly id: string;
  readonly tipo: ItemKind;
  readonly rotulo: string;
  readonly titulo?: string;
  readonly enunciado_geral?: string;
  readonly resposta_geral?: string;
  readonly latex: string;
  readonly resposta?: string;
  /** 16 primeiros caracteres do sha256 dos campos que a IA lê. */
  readonly hash: string;
}

export interface BuiltItem {
  readonly nodeId: string;
  readonly chapter: number;
  readonly item: MathItem;
}

/** Os campos que entram no hash, na regra do `fatiar.py`: só os preenchidos, chaves em ordem. */
const HASHED_FIELDS = ["enunciado_geral", "latex", "resposta", "resposta_geral"] as const;

/**
 * Reproduz `json.dumps(base, ensure_ascii=False, sort_keys=True)` do Python: separadores `, ` e
 * `: `, sem escapar o que não é ASCII. `JSON.stringify` de cada valor dá o mesmo escape de aspas,
 * barra e controles.
 */
function pythonDumps(base: Readonly<Record<string, string>>): string {
  const entries = Object.keys(base)
    .sort()
    .map((key) => `${JSON.stringify(key)}: ${JSON.stringify(base[key])}`);
  return `{${entries.join(", ")}}`;
}

export function hashItem(
  item: Pick<MathItem, "latex" | "enunciado_geral" | "resposta" | "resposta_geral">,
): string {
  const base: Record<string, string> = {};
  for (const field of HASHED_FIELDS) {
    const value = item[field];
    if (value) base[field] = value;
  }
  return createHash("sha256").update(pythonDumps(base), "utf8").digest("hex").slice(0, 16);
}

/** Uma linha da árvore do livro, como a conferência a enxerga. */
export interface TreeRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly title: string | null;
  readonly originalLabel: string | null;
  readonly bodyLatex: string;
  readonly sortKey: string;
  readonly question: {
    readonly statementLatex: string;
    readonly answerLatex: string;
    readonly solutionLatex: string;
    /** O texto das alternativas corretas, quando a questão é objetiva. */
    readonly correctOptions: readonly string[];
  } | null;
}

/** Comparação por bytes, a ordem do fractional index (D38). */
const bySortKey = (a: Pick<TreeRow, "sortKey">, b: Pick<TreeRow, "sortKey">): number => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);

const TENS = ["", "X", "XX", "XXX", "XL", "L", "LX", "LXX", "LXXX", "XC"];
const UNITS = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
/** `I` a `XCIX`, sem o `L` sozinho, que como rótulo é letra. */
const ROMAN: Readonly<Record<string, number>> = Object.fromEntries(
  TENS.flatMap((tens, t) => UNITS.map((unit, u) => [tens + unit, t * 10 + u] as const)).filter(([text]) => text && text !== "L"),
);

/** `I` → 1, `3` → 3; o que não é número (`APÊNDICE I`, `C`, `Apresentação`) não tem número próprio. */
export function chapterNumber(label: string | null): number | null {
  const text = (label ?? "").trim();
  if (/^\d+$/.test(text)) return Number(text);
  return ROMAN[text.toUpperCase()] ?? null;
}

/** O capítulo sem número próprio (apêndice, `C1`, questões de vestibulares) num livro numerado: 901, 902… */
const FIRST_UNNUMBERED = 901;

export type ChapterRow = Pick<TreeRow, "id" | "kind" | "originalLabel" | "sortKey">;

/**
 * O número de cada capítulo do livro. Quem não tem número próprio ganha um pela ordem: 901, 902… no livro
 * numerado (a chave do que já existe não muda), e 1, 2… no livro em que nenhum tem (a prova da ANPEC).
 */
export function chapterNumbers(rows: readonly ChapterRow[]): ReadonlyMap<string, number> {
  const chapters = rows.filter((row) => row.kind === "CHAPTER").sort(bySortKey);
  let next = chapters.some((row) => chapterNumber(row.originalLabel) !== null) ? FIRST_UNNUMBERED : 1;
  return new Map(chapters.map((row) => [row.id, chapterNumber(row.originalLabel) ?? next++]));
}

/** `Capítulo 3 Conjuntos`, `Apêndice B Matrizes`, `Macroeconomia`. */
export function chapterName(row: Pick<TreeRow, "originalLabel" | "title">): string {
  const label = (row.originalLabel ?? "").trim();
  const prefix = chapterNumber(label) !== null ? "Capítulo" : /^[A-Z]$/i.test(label) ? "Apêndice" : "";
  return [prefix, label, (row.title ?? "").trim()].filter(Boolean).join(" ") || "Capítulo sem nome";
}

const pad2 = (n: number): string => String(n).padStart(2, "0");


/**
 * Os itens do livro na ordem da leitura. `onlyChapter` restringe a um capítulo (o número do livro: 1 = "I";
 * para o capítulo sem número, o de `chapterNumbers`).
 */
export function buildItems(rows: readonly TreeRow[], options: { readonly onlyChapter?: number } = {}): BuiltItem[] {
  const children = new Map<string | null, TreeRow[]>();
  for (const row of rows) {
    const list = children.get(row.parentId) ?? [];
    list.push(row);
    children.set(row.parentId, list);
  }
  for (const list of children.values()) list.sort(bySortKey);

  const byId = new Map(rows.map((row) => [row.id, row]));
  const hasChildren = (row: TreeRow): boolean => (children.get(row.id)?.length ?? 0) > 0;

  const out: BuiltItem[] = [];
  const roots = (children.get(null) ?? []).filter((row) => byId.has(row.id));

  let chapter: number | null = null;
  let sectionCount = 0;
  let sectionId: string | null = null;
  /** Subtítulo sem rótulo (Stewart): `.ts<ordem na seção>`, para não virar `.t` repetido. */
  let unlabeledCount = 0;
  let unlabeledExamples = 0;
  /** O motor recusa chave repetida: um id que já saiu ganha `~2`, `~3`… */
  const usedIds = new Map<string, number>();

  const push = (row: TreeRow, item: Omit<MathItem, "hash">): void => {
    if (chapter === null) return;
    if (options.onlyChapter !== undefined && chapter !== options.onlyChapter) return;
    const seen = usedIds.get(item.id) ?? 0;
    usedIds.set(item.id, seen + 1);
    const unique = seen === 0 ? item : { ...item, id: `${item.id}~${seen + 1}` };
    const clean: Omit<MathItem, "hash"> = Object.fromEntries(
      Object.entries(unique).filter(([, value]) => value !== undefined && value !== ""),
    ) as Omit<MathItem, "hash">;
    out.push({ nodeId: row.id, chapter, item: { ...clean, hash: hashItem(clean) } });
  };

  const label = (row: TreeRow): string => (row.originalLabel ?? "").trim().replace(/\)$/, "");

  /** As questões-pai, de fora para dentro, até a alínea. */
  const ancestorsOf = (row: TreeRow): TreeRow[] => {
    const chain: TreeRow[] = [];
    let parent = row.parentId === null ? undefined : byId.get(row.parentId);
    while (parent && parent.kind === "QUESTION") {
      chain.unshift(parent);
      parent = parent.parentId === null ? undefined : byId.get(parent.parentId);
    }
    return chain;
  };

  /**
   * Trecho que começa no meio de um capítulo: o grupo de exercícios solto antes do primeiro `CHAPTER`,
   * rotulado com o número do capítulo anterior a ele, é o fim desse capítulo.
   */
  const numbers = chapterNumbers(rows);
  const firstChapter = chapterNumber(roots.find((row) => row.kind === "CHAPTER")?.originalLabel ?? null);
  const isChapterTail = (row: TreeRow): boolean =>
    row.parentId === null && row.kind === "QUESTION_GROUP" && firstChapter !== null && chapter === null &&
    chapterNumber(row.originalLabel) === firstChapter - 1;

  const visit = (row: TreeRow): void => {
    if (isChapterTail(row)) {
      chapter = chapterNumber(row.originalLabel);
    } else if (row.kind === "CHAPTER") {
      chapter = numbers.get(row.id) ?? null;
      sectionCount = 0;
      sectionId = null;
      unlabeledCount = 0;
      unlabeledExamples = 0;
      if (chapter !== null && row.bodyLatex.trim()) {
        push(row, { id: `cap${pad2(chapter)}-s00.intro`, tipo: "teoria", rotulo: chapterNumber(row.originalLabel) === null ? chapterName(row) : `Capítulo ${chapter}`, latex: row.bodyLatex });
      }
    } else if (chapter !== null && row.kind === "SECTION") {
      sectionCount += 1;
      unlabeledCount = 0;
      unlabeledExamples = 0;
      const roman = (row.originalLabel ?? "").trim();
      sectionId = `cap${pad2(chapter)}-s${pad2(ROMAN[roman.toUpperCase()] ?? sectionCount)}`;
      if (row.bodyLatex.trim()) {
        push(row, { id: `${sectionId}.intro`, tipo: "teoria", rotulo: `Seção ${roman}`, latex: row.bodyLatex });
      }
    } else if (chapter !== null && sectionId !== null && row.kind === "SUBSECTION" && row.bodyLatex.trim()) {
      const lab = (row.originalLabel ?? "").trim();
      if (!lab) unlabeledCount += 1;
      push(row, {
        id: lab ? `${sectionId}.t${lab}` : `${sectionId}.ts${unlabeledCount}`,
        tipo: "teoria",
        rotulo: `Item ${lab}`,
        ...(row.title ? { titulo: row.title } : {}),
        latex: row.bodyLatex,
      });
    } else if (chapter !== null && row.kind === "EXAMPLE" && row.bodyLatex.trim()) {
      // O exemplo resolvido traz a conta e o resultado impressos. O rótulo pode vir com a seção (`5.4:3`).
      const lab = label(row).split(":").pop()?.trim() ?? "";
      if (!lab) unlabeledExamples += 1;
      push(row, {
        id: `${sectionId ?? `cap${pad2(chapter)}-s00`}.x${(lab || `s${unlabeledExamples}`).replace(/\s+/g, "")}`,
        tipo: "teoria",
        rotulo: `Exemplo ${lab}`.trim(),
        latex: row.bodyLatex,
      });
    } else if (chapter !== null && row.kind === "QUESTION" && row.question) {
      // Livro sem seções (os exercícios vêm direto no capítulo): a seção é a `s00`, e a alínea
      // impressa como "(a)" entra no id sem os parênteses.
      const section = sectionId ?? `cap${pad2(chapter)}-s00`;
      const letter = (r: TreeRow): string => (sectionId === null ? label(r).replace(/^\(/, "") : label(r));
      const question = row.question;
      const chain = ancestorsOf(row);
      if (chain.length > 0) {
        const num = chain.map(letter).join("");
        const general = chain.map((p) => p.question?.statementLatex ?? "").filter(Boolean).join("\n\n");
        const generalAnswer = chain.map((p) => p.question?.answerLatex ?? "").filter(Boolean).join("\n\n");
        push(row, {
          id: `${section}.e${num}${letter(row)}`,
          tipo: "exercicio",
          rotulo: sectionId === null ? `Exercício ${num}(${letter(row)})` : `Exercício ${num}${label(row)}`,
          enunciado_geral: general,
          resposta_geral: generalAnswer,
          latex: question.statementLatex,
          resposta: question.answerLatex || question.correctOptions.join("; "),
        });
      } else if (!hasChildren(row)) {
        push(row, {
          id: `${section}.e${letter(row)}`,
          tipo: "exercicio",
          rotulo: `Exercício ${letter(row)}`,
          latex: question.statementLatex,
          resposta: question.answerLatex || question.solutionLatex || question.correctOptions.join("; "),
        });
      }
    }
    for (const child of children.get(row.id) ?? []) visit(child);
  };

  for (const root of roots) visit(root);
  return out;
}
