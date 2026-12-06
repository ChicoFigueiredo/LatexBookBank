import { latexProblem } from "./latex-guard";

/**
 * A trava da captura do livro **digital** (a *Álgebra* de Baldor): o que nunca entra no acervo sem
 * alguém olhar. É a irmã de `capture-guard.ts` (a da *Aritmética*, lida por OCR), com a diferença que
 * muda tudo: aqui o PDF tem texto de verdade. A camada de texto traz os glifos certos — as letras, os
 * dígitos, a prosa — e erra só a **ordem** da conta (a fração empilhada, o expoente miúdo). Então:
 *
 * - o que o perfil montou pela geometria (`item.latex`) é o melhor que há; a visão só entra onde ele
 *   falhou, e a leitura dela precisa **se parecer com a camada**: o mesmo conjunto de dígitos e de
 *   letras (o expoente trocado de 6 por 5, o índice de radical perdido, o "x" que virou "X");
 * - o texto da camada serve de régua, mesmo desordenado: a conta sai fora de ordem, mas os dígitos e
 *   as letras estão todos lá — e o que a visão escreve que a camada não tem, ou o contrário, é erro.
 *
 * As travas valem na hora de **usar** a leitura — também a que já está guardada, sem chamar a IA de
 * novo — e dizem o motivo em palavras. Este arquivo só decide; quem monta o LaTeX do item é
 * `approval-latex.ts` (`guardDigital`).
 *
 * Calibrado na varredura real da Álgebra (1.462 leituras da visão): a camada de um item que precisa
 * da visão tem os dígitos que a conta usa, mas perde os que ficam empilhados (o "1" de 1/2 e o
 * expoente fracionário miúdo) e ganha os do item vizinho. Por isso o critério **não** é "tudo
 * igual", e sim o **conflito**: a leitura escreve um dígito que a camada não tem **e** deixa de
 * escrever um que a camada tem — a troca, o sinal do erro de expoente e de índice. Só ter a mais ou
 * só ter a menos é o normal da camada incompleta.
 */

/** Os prompts de visão do perfil digital: é o que marca o item das varreduras feitas antes da trava. */
const DIGITAL_VISION_PROMPTS: ReadonlySet<string> = new Set(["algebra-item", "algebra-teoria"]);

/**
 * O item é do livro digital: o perfil o marcou (`metadata.digitalGuard`), ou — nas varreduras feitas
 * antes de a trava existir — pediu um dos prompts de visão do perfil.
 */
export function isDigitalBook(metadata: Readonly<Record<string, unknown>>): boolean {
  if (metadata["digitalGuard"] !== undefined) return true;
  const prompt = metadata["visionPrompt"];
  return typeof prompt === "string" && DIGITAL_VISION_PROMPTS.has(prompt);
}

/** O mínimo de dígitos e letras na camada para a comparação valer: menos que isso é ruído. */
const MIN_TOKENS = 3;
/** Abaixo desta fração dos dígitos e letras da camada na leitura da visão, ela perdeu o item. */
export const DIGITAL_MIN_COVERAGE = 0.25;
/** Abaixo desta fração das palavras da teoria na leitura da visão, ela perdeu texto da página. */
export const DIGITAL_MIN_WORDS = 0.5;
/** Quantas palavras que a camada não tem a leitura de um item pode trazer: uma é a instrução que vazou. */
const MAX_NEW_WORDS = 1;

/** Tira os comandos e os nomes de ambiente: sobram as letras e os dígitos que a página imprime. */
const bare = (text: string): string =>
  text
    .replace(/\\(?:begin|end)\s*\{[A-Za-z*]+\}/g, " ")
    .replace(/\\[A-Za-z]+/g, " ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

const bagOf = (items: readonly string[]): Map<string, number> => {
  const bag = new Map<string, number>();
  for (const item of items) bag.set(item, (bag.get(item) ?? 0) + 1);
  return bag;
};

/** O que há em `a` e não em `b`, contando a repetição. */
function minus(a: readonly string[], b: readonly string[]): string[] {
  const left = bagOf(b);
  const rest: string[] = [];
  for (const token of a) {
    const count = left.get(token) ?? 0;
    if (count > 0) left.set(token, count - 1);
    else rest.push(token);
  }
  return rest;
}

const charsOf = (text: string): string[] => bare(text).match(/[A-Za-z0-9]/g) ?? [];
const wordsOf = (text: string): string[] => bare(text).toLowerCase().match(/[a-z]{4,}/g) ?? [];
const isDigit = (char: string): boolean => char >= "0" && char <= "9";

/** O "R." que a visão escreve: o item deste livro não o imprime (as respostas vão ao fim). */
const ANSWER_MARK = /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/;
/** O número do item no começo da leitura: "21. …", "$21.$ …". */
const LEAD_NUMBER = /^\s*\$?\s*(\d{1,3})\s*[.)]/;

/**
 * O texto que a página dá do trecho, sem o número do item: o LaTeX que o perfil montou, quando há
 * (tem a estrutura certa), senão o texto da camada, desordenado mas com os glifos.
 */
export interface DigitalReference {
  readonly text: string;
  readonly latex: string | null;
}

const referenceOf = (reference: DigitalReference): string =>
  reference.latex !== null && reference.latex.trim() !== "" && reference.latex !== reference.text ? reference.latex : reference.text;

/** A leitura sem o número do começo; `null` quando ela não o tem. */
const afterLead = (text: string): string => text.replace(LEAD_NUMBER, "");

/**
 * O conflito: a leitura escreve um que a página não tem **e** deixa de escrever um que a
 * página tem. É o que o erro de expoente e de índice faz (o 6 que virou 5, o 3 que virou 2).
 */
function digitConflict(reference: readonly string[], reading: readonly string[], withCase = false): string | null {
  const added = minus(reading, reference);
  const dropped = minus(reference, reading);
  const extra = added.filter(isDigit);
  const lost = dropped.filter(isDigit);
  if (extra.length > 0 && lost.length > 0) {
    const show = (digits: readonly string[]): string => [...new Set(digits)].sort().join(", ");
    return `a leitura escreve ${show(extra)} onde a página tem ${show(lost)}: expoente ou índice trocado`;
  }
  // A variável que a visão escreveu com a outra caixa: "x" na página, "X" na leitura. Só no exercício, que é conta:
  // na teoria a prosa tem a maiúscula que a camada perdeu ("Tendremos").
  if (!withCase) return null;
  const swapped = added.find((char) => !isDigit(char) && dropped.includes(char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()));
  return swapped === undefined ? null : `a leitura escreve "${swapped}" onde a página tem a mesma letra em outra caixa (maiúscula/minúscula trocada)`;
}

export interface DigitalReading {
  /** O LaTeX que entraria no acervo, já com as correções do app (`modelLatex`, símbolos). */
  readonly ready: string;
  readonly reference: DigitalReference;
  /** O número do item (questão); `null` na teoria. */
  readonly number: string | null;
  /** O livro não imprime a resposta no item (`metadata.answerless`): um "R." na leitura é invenção. */
  readonly answerless: boolean;
}

/** As palavras de teoria que a camada tem e a leitura não, em fração das que a camada tem. */
function wordCoverage(reference: readonly string[], reading: readonly string[]): number {
  return reference.length === 0 ? 1 : 1 - minus(reference, reading).length / reference.length;
}

/** O texto que o modelo escreve em vez do LaTeX: "a imagem está vazia", "transcrição". */
const META_TEXT = /imagem|transcri|n[ãa]o h[áa]|\bvazia\b|the image|no text/i;

/**
 * Por que a leitura da visão não vale para o item de **exercício**, ou `null` quando passa: o LaTeX
 * não compila, o número do item não é o do perfil, vários itens, "R." num livro que não o imprime, e
 * a leitura não se parece com a página.
 */
export function questionReadingProblem({ ready, reference, number, answerless }: DigitalReading): string | null {
  if (ready.trim() === "") return "a leitura da visão veio vazia";

  const form = latexProblem(ready);
  if (form !== null) return `a leitura da visão não compila (${form})`;

  const lead = LEAD_NUMBER.exec(ready);
  if (number !== null) {
    if (lead === null) return `a leitura da visão perdeu o número do item (${number}.)`;
    if (lead[1] !== number) return `a leitura da visão começa no item ${lead[1]} e o item é o ${number}: o recorte pegou outro item`;
  }
  const body = afterLead(ready);

  // Um só item: nada de outra linha numerada, nem do "k+1." no meio.
  if (/\n\s*\$?\s*\d{1,3}\s*[.)]\s+\S/.test(body)) return "a leitura da visão traz outro item numerado numa linha à parte: o recorte juntou itens";
  const next = number === null ? Number.NaN : Number.parseInt(number, 10) + 1;
  if (Number.isFinite(next) && new RegExp(`(?:^|[\\s$])${next}\\s*\\.\\s+(?=\\S)`).test(body)) {
    return `a leitura da visão traz também o item ${next}: o recorte juntou itens`;
  }
  if (answerless && ANSWER_MARK.test(body)) return 'a leitura da visão traz um "R.", e o livro não imprime a resposta no item: é invenção';

  // A leitura se parece com a página: só quando a camada tem o que comparar.
  const page = afterLead(referenceOf(reference));
  const pageChars = charsOf(page);
  if (pageChars.length < MIN_TOKENS) return null;
  const readChars = charsOf(body);
  const conflict = digitConflict(pageChars, readChars, true);
  if (conflict !== null) return conflict;
  const coverage = 1 - minus(pageChars, readChars).length / pageChars.length;
  if (coverage < DIGITAL_MIN_COVERAGE) {
    return `a leitura da visão tem só ${Math.round(coverage * 100)}% dos dígitos e letras que a página tem neste item: pode ser outro item`;
  }
  const newWords = minus(wordsOf(body), wordsOf(page));
  if (newWords.length > MAX_NEW_WORDS) {
    return `a leitura da visão tem palavras que a página não tem neste item (${newWords.slice(0, 4).join(", ")}): texto inventado`;
  }
  const length = (text: string): number => text.replace(/\\[A-Za-z]+|[\s{}$\\^_]/g, "").length;
  if (length(page) >= 15 && length(body) > 3 * length(page) + 80) return "a leitura da visão é muito maior que o texto do item: texto inventado";
  return null;
}

/**
 * Por que a leitura da visão não vale para o trecho de **teoria**, ou `null` quando passa: o LaTeX não
 * compila, ela é uma frase do modelo ("a imagem está vazia"), perdeu a prosa da página, ou troca
 * dígitos. A teoria tem a camada mais completa que o exercício e a visão lê só a faixa que a
 * geometria não explicou: palavras a mais são a prosa do entorno, e por isso não contam.
 */
export function contentReadingProblem({ ready, reference }: DigitalReading): string | null {
  if (ready.trim() === "") return "a leitura da visão veio vazia";

  const form = latexProblem(ready);
  if (form !== null) return `a leitura da visão não compila (${form})`;
  if (META_TEXT.test(ready) && !META_TEXT.test(reference.text)) return "a leitura da visão é uma frase do modelo, não o texto da página";

  const page = referenceOf(reference);
  const pageChars = charsOf(page);
  if (pageChars.length < MIN_TOKENS) return null;
  const readChars = charsOf(ready);
  const conflict = digitConflict(pageChars, readChars);
  if (conflict !== null) return conflict;
  const pageWords = wordsOf(page);
  if (pageWords.length >= 4) {
    const coverage = wordCoverage(pageWords, wordsOf(ready));
    if (coverage < DIGITAL_MIN_WORDS) return `a leitura da visão perdeu texto da página (só ${Math.round(coverage * 100)}% das palavras)`;
  }
  return null;
}
