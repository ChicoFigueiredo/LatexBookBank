/**
 * As resoluções que as provas ANPEC copiam dos livros de questões, item por item (ADR 0025), e a Resposta que um livro
 * pode dar a um item que o gabarito oficial não cobre.
 *
 * Quem decide o que casa com o quê é o gerador (`lbb-ensaios/anpec/resolucoes/gera_resolucoes.py`): ele lê o livro, casa
 * a questão pela chave `ANPEC:<ano>:<prova>:<questão>[:<item>]` **e** pelo enunciado, e grava `provas/<ano>/resolucoes.json`
 * com a origem de cada trecho. Este arquivo é o outro lado: lê esse JSON e diz o que cada nó da prova recebe — a Resolução
 * (junção, nunca substituição), as tags, a Resposta do livro quando o gabarito não tem e as âncoras `SOLUTION` — sem tocar
 * em banco, para que o `apply-anpec-prova.ts` (carga nova ou `--substituir`) e o `apply-anpec-resolucoes.ts` (carga que já
 * está no banco) usem a mesma regra.
 *
 * **A Resposta do gabarito prevalece.** O livro só preenche a Resposta de um item que está vazio (1990–1992 e os que o
 * gabarito não traz), com a tag `resposta-do-livro`; onde há gabarito e o livro discorda, a Resposta fica como está e o
 * item leva `resolucao-revisar` (a cópia entra assim mesmo, como diz o ADR).
 */
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { latexProblem } from "./latex-guard";

/** A tag das questões que receberam resolução copiada de livro (a mesma da aprovação cruzada, ADR 0013). */
export const COPIED_RESOLUTION_TAG = "resolucao-do-livro";
/** A tag da questão em que o livro discorda do gabarito, ou cujo texto herdou símbolo ilegível: alguém precisa olhar. */
export const COPIED_REVIEW_TAG = "resolucao-revisar";
/** A tag da questão cuja Resposta veio do veredito do livro, porque o gabarito oficial não a traz. */
export const BOOK_ANSWER_TAG = "resposta-do-livro";

/** A âncora SOLUTION guarda esta marca no `metadataJson`: é por ela que a carga acha as que ela mesma criou. */
export const COPIED_SOLUTION_ANCHOR = '"resolucaoCopiada":true';

export interface AncoraResolucao {
  /** O PDF do livro (Asset). */
  readonly ativo: string;
  /** A publicação do livro: a âncora é dele, e o nó que a recebe é de outra publicação. */
  readonly publicacao: string;
  readonly pagina: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface FonteRepetida {
  readonly livro: string;
  readonly titulo: string;
  readonly edicao: string;
  readonly paginas: readonly number[];
  readonly origem: string;
}

export interface EntradaResolucao {
  /** `ANPEC:<ano>:<prova>:<questão>` (a questão inteira) ou `…:<item>` (o item). */
  readonly chave: string;
  /** O id do livro no Calibre ("3383"). */
  readonly livro: string;
  readonly titulo: string;
  readonly edicao: string;
  readonly publicacaoId: string;
  /** As páginas do PDF do livro onde está o texto. */
  readonly paginas: readonly number[];
  /** O texto do livro, como está (sem o marcador de item). */
  readonly latex: string;
  /** O "Verdadeiro."/"Falso." do começo do texto, quando há. Nunca é Resposta sozinho. */
  readonly veredito: "V" | "F" | null;
  /**
   * O veredito que o texto tem, quando o gerador o anulou (`veredito` null) porque o anexo de respostas dos autores do livro
   * (conferência dos exames sem gabarito, 1990–1992) diverge dele ou não o confirma: a Resolução entra, a Resposta não.
   */
  readonly vereditoTexto?: "V" | "F";
  /** A resposta do anexo dos autores para o item ("V", "F" ou vazio), só nos exames sem gabarito. */
  readonly anexo?: string;
  readonly ancoras: readonly AncoraResolucao[];
  readonly origem: string;
  /** Outros livros que trazem o mesmo texto (entra uma vez só, com a outra fonte registrada). */
  readonly tambem?: readonly FonteRepetida[];
}

export interface Resolucoes {
  readonly ano: number;
  readonly entradas: readonly EntradaResolucao[];
}

/** O que o plano diz de um nó: a Resolução, as tags, a Resposta (só se o livro a dá) e as âncoras. */
export interface ResolutionPlan {
  /** Os trechos copiados, já com marca e crédito, prontos para `mergeCopiedSolution`. */
  readonly blocks: readonly string[];
  readonly solutionLatex: string;
  readonly tags: readonly string[];
  /** A Resposta que o livro dá (só quando o gabarito não tem); `null` = não mexe na Resposta. */
  readonly bookAnswer: "V" | "F" | null;
  readonly anchors: readonly AncoraResolucao[];
  /** Figuras citadas por `\includegraphics` nos trechos: o recorte do livro (da publicação dele) é reaproveitado. */
  readonly figures: readonly { readonly name: string; readonly publicacaoId: string }[];
  /** Por que o item foi à revisão (para o relatório). */
  readonly reviewReasons: readonly string[];
  /** Os trechos do livro que NÃO foram copiados porque o LaTeX deles não compilaria, com o motivo. */
  readonly rejected: readonly { readonly origem: string; readonly livro: string; readonly motivo: string }[];
}

export function groupByChave(resolucoes: Resolucoes | null): ReadonlyMap<string, readonly EntradaResolucao[]> {
  const map = new Map<string, EntradaResolucao[]>();
  for (const entrada of resolucoes?.entradas ?? []) {
    const list = map.get(entrada.chave) ?? [];
    list.push(entrada);
    map.set(entrada.chave, list);
  }
  return map;
}

/* ───────────────────────────── crédito e marca ───────────────────────────── */

export const COPIED_MARK_PREFIX = "% [resolucao-copiada:";
const COPIED_MARK = /^% \[resolucao-copiada:[^\]\n]*\][ \t]*$/;
/** Qualquer marca de junção: a copiada e a nossa (`% [resolucao-lbr]`, que entrará depois). */
const ANY_MARK = /^% \[resolucao-(?:copiada|lbr)(?::[^\]\n]*)?\][ \t]*$/;

export function pageLabel(paginas: readonly number[]): string {
  if (paginas.length === 0) return "";
  const first = Math.min(...paginas);
  const last = Math.max(...paginas);
  return first === last ? `p. ${first}` : `pp. ${first}–${last}`;
}

function sourceLabel(source: { titulo: string; edicao: string; paginas: readonly number[] }): string {
  const parts = [source.titulo, source.edicao, pageLabel(source.paginas)].filter((part) => part !== "");
  return parts.join(", ");
}

/** A linha de crédito: o livro, a edição e a página do PDF de onde o trecho veio. */
export function creditLine(entrada: EntradaResolucao): string {
  const others = (entrada.tambem ?? []).map((other) => `também em ${escapeLatexText(sourceLabel(other))}`);
  const label = [`Resolução copiada de ${escapeLatexText(sourceLabel(entrada))} (página do PDF)`, ...others].join("; ");
  return `\\textit{${label}.}`;
}

/** O bloco de uma entrada: marca (comentário), crédito e o texto do livro como está. */
export function copiedBlock(entrada: EntradaResolucao, position: number): string {
  return `${COPIED_MARK_PREFIX}${entrada.livro}:${position}]\n${creditLine(entrada)}\n\n${entrada.latex.trim()}`;
}

interface SolutionPart {
  readonly mark: string | null;
  readonly text: string;
}

/** Parte a Resolução nas marcas de junção: o que vem antes da primeira marca (`mark: null`) e cada trecho marcado. */
function partsOf(solution: string): SolutionPart[] {
  const parts: SolutionPart[] = [];
  let mark: string | null = null;
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join("\n").trim();
    if (mark !== null || text !== "") parts.push({ mark, text });
    buffer = [];
  };
  for (const line of solution.split("\n")) {
    if (ANY_MARK.test(line)) {
      flush();
      mark = line.trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return parts;
}

/**
 * A Resolução depois da junção: o que a pessoa escreveu sem marca fica primeiro, depois os trechos copiados dos livros
 * (os desta rodada no lugar dos de uma rodada anterior) e por fim o que tem outra marca (as nossas, `resolucao-lbr`).
 * Rodar de novo com os mesmos trechos devolve a mesma Resolução; nunca apaga o que não é cópia.
 */
export function mergeCopiedSolution(existing: string, blocks: readonly string[]): string {
  const parts = partsOf(existing);
  const lead = parts.filter((part) => part.mark === null).map((part) => part.text);
  const others = parts.filter((part) => part.mark !== null && !COPIED_MARK.test(part.mark)).map((part) => `${part.mark}\n${part.text}`.trim());
  return [...lead, ...blocks, ...others].filter((piece) => piece.trim() !== "").join("\n\n");
}

/** A Resolução sem os trechos copiados (desfazer a cópia): o resto fica como está. */
export const withoutCopiedSolution = (existing: string): string => mergeCopiedSolution(existing, []);

/* ───────────────────────────── regras ───────────────────────────── */

const FIGURE = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g;

export function figureNamesIn(latex: string): string[] {
  return [...new Set([...latex.matchAll(FIGURE)].map((match) => match[1]!))];
}

/** O veredito comum dos livros que resolvem o item: `conflict` quando eles discordam entre si. */
export function bookVerdict(entradas: readonly EntradaResolucao[]): { readonly verdict: "V" | "F" | null; readonly conflict: boolean } {
  const verdicts = new Set(entradas.map((entrada) => entrada.veredito).filter((v): v is "V" | "F" => v !== null));
  if (verdicts.size === 0) return { verdict: null, conflict: false };
  if (verdicts.size > 1) return { verdict: null, conflict: true };
  return { verdict: [...verdicts][0]!, conflict: false };
}

const UNREADABLE_SYMBOL = /\\fbox\{\?\}/;

/** Os caracteres além do Latin-1 que o pdflatex do projeto aceita no texto (a lista da trava de LaTeX). */
const ACCEPTED_BEYOND_LATIN1 = new Set([..."–—‘’“”…•′″°ºª·«»"]);
const ALIGNMENT_ENVIRONMENTS = new Set(["tabular", "tabular*", "tabularx", "array", "matrix", "pmatrix", "bmatrix", "vmatrix", "Bmatrix", "Vmatrix", "cases", "align", "align*", "aligned", "alignedat", "split", "eqnarray", "eqnarray*", "gather", "gathered", "multline", "smallmatrix"]);

/** O grupo `{…}` que começa em `at` (depois de espaços): o índice logo depois dele, ou -1 se não há. */
function groupEnd(text: string, at: number): number {
  let i = at;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  if (text[i] !== "{") return -1;
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Por que o texto de um livro NÃO pode ser copiado como está: a leitura do livro às vezes deixa LaTeX que não compila (letra
 * grega solta no texto, `&` fora de tabela, `\frac` sem o segundo argumento, `$` sem fechar). Copiar assim derrubaria a
 * compilação da prova; o trecho vai para a lista de rejeitados, e o item para `resolucao-revisar`. `null` = pode copiar.
 */
export function copyProblem(latex: string): string | null {
  const guard = latexProblem(latex);
  if (guard !== null) return guard;
  for (const char of latex) {
    const code = char.codePointAt(0)!;
    if (code > 0xff && !ACCEPTED_BEYOND_LATIN1.has(char)) return `caractere solto no texto: ${char} (U+${code.toString(16).toUpperCase().padStart(4, "0")})`;
  }
  const bare = latex.replace(/\\[\\$%&#_{}]/g, "  ");
  for (const match of bare.matchAll(/\\d?frac(?![a-zA-Z])/g)) {
    const first = groupEnd(bare, match.index! + match[0].length);
    if (first < 0 || groupEnd(bare, first) < 0) return "\\frac sem os dois argumentos";
  }
  const stack: string[] = [];
  const tokens = [...bare.matchAll(/\\(begin|end)\{([A-Za-z*]+)\}|&/g)];
  for (const token of tokens) {
    if (token[0] === "&") {
      if (!stack.some((name) => ALIGNMENT_ENVIRONMENTS.has(name))) return "& fora de tabela ou ambiente alinhado";
    } else if (token[1] === "begin") stack.push(token[2]!);
    else stack.pop();
  }
  return null;
}

export interface ResolutionTarget {
  /** O nó é um item (0)–(4) de questão V/F: só ele tem veredito e pode receber a Resposta do livro. */
  readonly isItem: boolean;
  /** A Resposta que o nó tem hoje ("V", "F", "Anulado" ou ""). */
  readonly answer: string;
  /** Só item de questão V/F recebe Resposta do livro (a discursiva e a numérica não têm veredito). */
  readonly acceptsBookAnswer: boolean;
}

/** O que um nó da prova recebe, dadas as entradas do livro para a chave dele. Sem entrada, o plano é vazio. */
export function planResolution(all: readonly EntradaResolucao[], target: ResolutionTarget): ResolutionPlan {
  const rejected: { origem: string; livro: string; motivo: string }[] = [];
  const copiable: EntradaResolucao[] = [];
  for (const entrada of all) {
    const problem = copyProblem(entrada.latex);
    if (problem === null) copiable.push(entrada);
    else rejected.push({ origem: entrada.origem, livro: entrada.livro, motivo: problem });
  }
  if (all.length === 0) {
    return { blocks: [], solutionLatex: "", tags: [], bookAnswer: null, anchors: [], figures: [], reviewReasons: [], rejected: [] };
  }
  if (copiable.length === 0) {
    return {
      blocks: [], solutionLatex: "", tags: [COPIED_REVIEW_TAG], bookAnswer: null, anchors: [], figures: [],
      reviewReasons: rejected.map((r) => `trecho do livro ${r.livro} não copiado (${r.motivo})`), rejected,
    };
  }
  const entradas = copiable;
  const perBook = new Map<string, number>();
  const blocks = entradas.map((entrada) => {
    const position = (perBook.get(entrada.livro) ?? 0) + 1;
    perBook.set(entrada.livro, position);
    return copiedBlock(entrada, position);
  });

  const tags = [COPIED_RESOLUTION_TAG];
  const reviewReasons: string[] = [];
  let bookAnswer: "V" | "F" | null = null;

  if (target.isItem) {
    const { verdict, conflict } = bookVerdict(entradas);
    if (target.answer === "V" || target.answer === "F") {
      if (verdict !== null && verdict !== target.answer) reviewReasons.push(`o livro diz ${verdict} e o gabarito diz ${target.answer}`);
      if (conflict) reviewReasons.push("os livros discordam entre si");
    } else if (target.answer === "" && target.acceptsBookAnswer) {
      if (verdict !== null) {
        bookAnswer = verdict;
        tags.push(BOOK_ANSWER_TAG);
      } else if (conflict) {
        reviewReasons.push("os livros discordam entre si e o gabarito não traz Resposta");
      }
    }
  }
  if (entradas.some((entrada) => UNREADABLE_SYMBOL.test(entrada.latex))) reviewReasons.push("o texto do livro tem símbolo ilegível (\\fbox{?})");
  for (const r of rejected) reviewReasons.push(`trecho do livro ${r.livro} não copiado (${r.motivo})`);
  if (reviewReasons.length > 0) tags.push(COPIED_REVIEW_TAG);

  const seen = new Set<string>();
  const anchors = entradas.flatMap((entrada) => entrada.ancoras).filter((anchor) => {
    const key = `${anchor.ativo}:${anchor.pagina}:${anchor.x}:${anchor.y}:${anchor.w}:${anchor.h}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const figureSeen = new Set<string>();
  const figures = entradas
    .flatMap((entrada) => figureNamesIn(entrada.latex).map((name) => ({ name, publicacaoId: entrada.publicacaoId })))
    .filter((figure) => (figureSeen.has(`${figure.publicacaoId}:${figure.name}`) ? false : (figureSeen.add(`${figure.publicacaoId}:${figure.name}`), true)));
  return { blocks, solutionLatex: mergeCopiedSolution("", blocks), tags, bookAnswer, anchors, figures, reviewReasons, rejected };
}

/** As chaves do JSON que não existem na transcrição (a prova foi renumerada depois do gerador): ninguém as recebe. */
export function orphanKeys(resolucoes: Resolucoes | null, knownKeys: ReadonlySet<string>): string[] {
  return [...new Set((resolucoes?.entradas ?? []).map((entrada) => entrada.chave).filter((chave) => !knownKeys.has(chave)))];
}
