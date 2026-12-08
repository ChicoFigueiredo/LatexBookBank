import { foldText } from "./text";

/**
 * O grupo de seção da chave de casamento de um livro de resoluções (ADR 0013): o do Solucionario do
 * *Cálculo* de Larson, em que a numeração dos exercícios recomeça a cada seção.
 *
 *     "2.4"   o capítulo 2, seção 4 ("2.4 Ejercicios")
 *     "P.1"   o capítulo P (de "Preparación para el cálculo"), seção 1
 *     "2.R"   os "Ejercicios de repaso" do capítulo 2
 *     "2.SP"  a "Solución de problemas" do capítulo 2
 *
 * O livro de resoluções escreve o grupo em `metadata.resolutionGroup` de cada resolução (com um dos
 * quatro formatos acima). O livro resolvido não guarda o grupo num campo: ele está no **caminho** da
 * questão — o título da seção ("P.1 Gráficas y modelos"), o rótulo do grupo de exercícios ("Ejercicios
 * de repaso") e o capítulo —, e quem monta o `ResolvableQuestion` entrega esse caminho. Daí a chave
 * canônica sair do caminho **inteiro** e aceitar o que o outro perfil tenha escrito: "P.1", "Sección
 * 2.4", "2.4 Ejercicios", ou o repaso sob o capítulo "Capítulo 2".
 */

/** Um ancestral da questão no livro resolvido: o tipo do nó, o rótulo impresso e o título. */
export interface GroupPathEntry {
  readonly kind: string;
  readonly label: string | null;
  readonly title: string | null;
}

const CHAPTER_SECTION = /(?:^|[^\w.])(P|\d{1,2})\.(\d{1,2})(?!\d)(?!\.\d)/i;
const REVIEW = /\b(repaso|review)\b/;
const PROBLEMS = /\b(solucion de problemas|problem solving)\b/;

const normalize = (value: string): string => foldText(value).toLowerCase();

/** "2.04" e "2.4" são a mesma seção; "p.1" e "P.1" também. */
const canonical = (chapter: string, section: string): string =>
  `${chapter.toUpperCase()}.${/^\d+$/.test(section) ? String(Number.parseInt(section, 10)) : section.toUpperCase()}`;

/** A forma canônica do grupo que um livro de resoluções escreveu, ou `null` se não é de seção. */
export function sectionGroupOf(raw: string): string | null {
  const text = raw.trim();
  const match = /^(P|\d{1,2})\.(\d{1,2}|R|SP)$/i.exec(text);
  return match ? canonical(match[1]!, match[2]!) : null;
}

/** O capítulo de um nó: "2", "Capítulo 2", "CAPÍTULO P", "P". */
function chapterOf(path: readonly GroupPathEntry[]): string | null {
  for (const entry of path) {
    if (entry.kind !== "CHAPTER") continue;
    for (const text of [entry.label, entry.title]) {
      if (text === null) continue;
      const match = /(?:^|\s)(P|\d{1,2})(?=$|[\s.:\-–—])/i.exec(text.trim());
      if (match) return match[1]!.toUpperCase();
    }
  }
  return null;
}

/**
 * O grupo de uma questão do livro resolvido, pelo caminho dela (do pai mais próximo ao mais longe).
 *
 * Primeiro o capítulo.seção escrito em algum ancestral; sem ele, o "repaso" ou a "solución de
 * problemas" sob o capítulo.
 */
export function sectionKeyOf(path: readonly GroupPathEntry[]): string | null {
  for (const entry of path) {
    for (const text of [entry.label, entry.title]) {
      if (text === null) continue;
      const match = CHAPTER_SECTION.exec(text.trim());
      if (match) return canonical(match[1]!, match[2]!);
    }
  }
  const kind = path
    .flatMap((entry) => [entry.label, entry.title])
    .filter((text): text is string => text !== null)
    .map(normalize)
    .map((text) => (PROBLEMS.test(text) ? "SP" : REVIEW.test(text) ? "R" : null))
    .find((value) => value !== null);
  if (kind === undefined || kind === null) return null;
  const chapter = chapterOf(path);
  return chapter === null ? null : canonical(chapter, kind);
}

/** O grupo é de seção ("2.4", "2.R"), e não o número de um "Ejercicio N". */
export const isSectionGroup = (group: string): boolean => group.includes(".");
