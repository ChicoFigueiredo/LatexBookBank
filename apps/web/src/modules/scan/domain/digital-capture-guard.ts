import { UNICODE_MATH } from "@modules/latex/domain/latex-escape";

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
const DIGITAL_VISION_PROMPTS: ReadonlySet<string> = new Set([
  "algebra-item",
  "algebra-teoria",
  "guidorizzi-item",
  "guidorizzi-texto",
  "guidorizzi-formula",
  "stewart-item",
  "stewart-teoria",
  "stewart-resposta",
  "larson-item",
  "larson-teoria",
  "estat-item",
  "estat-teoria",
  "estat-resposta",
  "schaum-formula",
  "schaum-item",
]);

/**
 * O item é do livro digital: o perfil o marcou (`metadata.digitalGuard`), ou — nas varreduras feitas
 * antes de a trava existir — pediu um dos prompts de visão do perfil.
 */
export function isDigitalBook(metadata: Readonly<Record<string, unknown>>): boolean {
  if (metadata["digitalGuard"] !== undefined) return true;
  const prompt = metadata["visionPrompt"];
  return typeof prompt === "string" && DIGITAL_VISION_PROMPTS.has(prompt);
}


/** Os sinais de texto que o `pdflatex` com `inputenc` conhece (o primo `′` e `″` não estão: é erro de compilação). */
const TEXT_SIGNS = new Set([..."–—‘’“”…•°ºª·«»"]);

/** O caractere que o `pdflatex` não sabe escrever: fora do latin-1, dos sinais de texto e dos símbolos de conta. */
export const unsupportedChar = (char: string): boolean => {
  const code = char.codePointAt(0)!;
  return !(code <= 0xff || TEXT_SIGNS.has(char) || UNICODE_MATH[char] !== undefined);
};

/**
 * O texto da camada sem os caracteres que o `pdflatex` recusa — as peças dos parênteses altos (⎛ ⎜ ⎝) e
 * o primo `′`, que a fonte `Symbol` entrega. Cada um vira o símbolo ilegível (U+E000), e o escape do app o
 * escreve como `\fbox{?}`: compila, e a caixa diz que ali faltou um símbolo.
 */
export const withoutUnsupported = (text: string): string => [...text].map((char) => (unsupportedChar(char) ? "\uE000" : char)).join("");

/**
 * Os rótulos dos eixos de um gráfico que a camada põe no fim do enunciado: "… y x 2 4 6 8" (o `y`, o `x` e
 * as marcas). Só a cauda que começa em "y x" e segue em letras de eixo e números curtos; o resto do texto
 * fica. É o que a revisão chamou de `numero-solto-no-fim`.
 */
const AXIS_LABELS_TAIL = /\s+y\s+x(?:\s+(?:[xyzt]|-?\d{1,2}))*\s*$/;

export const withoutAxisLabels = (text: string): string => text.replace(AXIS_LABELS_TAIL, "");

/** `\frac` e `\binom` pedem dois argumentos; `\sqrt`, um (com o índice opcional). */
const TWO_ARGUMENTS = /^(?:frac|dfrac|tfrac|binom)$/;

/** Onde o grupo `{…}` que começa em `from` termina, ou -1. */
function groupEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * O que o `latexProblem` não vê e o `pdflatex` vê: a conta lida pela visão com um `$` dentro de uma
 * chave (`\frac{$a$}{$b$}`), o `\left` sem o `\right` na mesma fórmula, o `\frac` com um argumento só
 * e o `\sqrt` sem argumento. Mede cada fórmula (`$…$`, `$$…$$`, `\[…\]`, `\(…\)`) por si.
 */
export function mathStructureProblem(latex: string): string | null {
  let mathFrom = -1;
  let closer = "";
  const verify = (math: string): string | null => {
    const lefts = (math.match(/\\left(?![A-Za-z])/g) ?? []).length;
    const rights = (math.match(/\\right(?![A-Za-z])/g) ?? []).length;
    if (lefts !== rights) return "\\left e \\right não fecham dentro da mesma fórmula";
    const accent = /\\[\^~"'`=.]/.exec(math);
    if (accent) return `acento de texto (${accent[0]}) dentro da fórmula`;
    let depth = 0;
    for (let i = 0; i < math.length; i++) {
      const char = math[i];
      if (char === "_" || char === "^") {
        // O índice e o expoente pedem o que indexar: a linha de resposta "____" lida como fórmula ("\[ Respuesta: ____ \]")
        // era "Missing { inserted". Um `_` seguido de outro, de `}` ou do fim da fórmula não tem argumento.
        const after = math.slice(i + 1).trimStart()[0];
        if (after === undefined || after === "_" || after === "^" || after === "}") return `"${char}" sem o que indexar dentro da fórmula (a linha de resposta ____ não é conta)`;
      } else if (char === "\\") {
        const command = /^[A-Za-z]+/.exec(math.slice(i + 1))?.[0] ?? "";
        if (TWO_ARGUMENTS.test(command)) {
          const first = math.slice(i + 1 + command.length).search(/\S/);
          const at = first < 0 ? -1 : i + 1 + command.length + first;
          if (at < 0 || math[at] !== "{") return `\\${command} sem o primeiro argumento`;
          const end = groupEnd(math, at);
          const rest = end < 0 ? -1 : math.slice(end + 1).search(/\S/);
          if (end < 0 || rest < 0 || math[end + 1 + rest] !== "{") return `\\${command} com um argumento só`;
        } else if (command === "sqrt") {
          const after = math.slice(i + 5).replace(/^\s*(?:\[[^\]]*\])?\s*/, "");
          if (after === "") return "\\sqrt sem argumento";
        }
        i += command === "" ? 1 : command.length;
      } else if (char === "{") depth++;
      else if (char === "}") depth--;
    }
    return depth === 0 ? null : "chaves da fórmula sem fechar";
  };
  for (let i = 0; i < latex.length; i++) {
    const char = latex[i];
    if (char === "\\") {
      const next = latex[i + 1] ?? "";
      if (mathFrom < 0 && (next === "[" || next === "(")) {
        mathFrom = i + 2;
        closer = next === "[" ? "\\]" : "\\)";
      } else if (mathFrom >= 0 && latex.startsWith(closer, i)) {
        const problem = verify(latex.slice(mathFrom, i));
        if (problem !== null) return problem;
        mathFrom = -1;
      } else if (mathFrom < 0 && (next === "]" || next === ")")) {
        // O "\]" que sobra depois de uma conta já fechada ("… \] \]"): o `pdflatex` para em "Bad math environment delimiter".
        return `\\${next} fecha uma fórmula que não foi aberta`;
      }
      i++;
    } else if (char === "$") {
      const display = latex[i + 1] === "$";
      if (mathFrom < 0) {
        mathFrom = i + (display ? 2 : 1);
        closer = display ? "$$" : "$";
        if (display) i++;
      } else if (latex.startsWith(closer, i)) {
        const problem = verify(latex.slice(mathFrom, i));
        if (problem !== null) return problem;
        mathFrom = -1;
        if (closer === "$$") i++;
      }
    }
  }
  return null;
}

/** `latexProblem` do app, mais o que o `pdflatex` recusa e ele não vê (estrutura da fórmula, `′`). */
export function digitalLatexProblem(latex: string): string | null {
  const form = latexProblem(latex);
  if (form !== null) return form;
  const unsupported = [...latex].find(unsupportedChar);
  if (unsupported !== undefined) return `caractere que o pdflatex não escreve: ${unsupported} (U+${unsupported.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`;
  return mathStructureProblem(latex);
}

/** O mínimo de dígitos e letras na camada para a comparação valer: menos que isso é ruído. */
const MIN_TOKENS = 3;
/** Abaixo desta fração dos dígitos e letras da camada na leitura da visão, ela perdeu o item. */
export const DIGITAL_MIN_COVERAGE = 0.25;
/** Abaixo desta fração das palavras da teoria na leitura da visão, ela perdeu texto da página. */
export const DIGITAL_MIN_WORDS = 0.5;
/** Quantas palavras que a camada não tem a leitura de um item pode trazer: uma é a instrução que vazou. */
const MAX_NEW_WORDS = 1;
/** Abaixo desta fração das palavras da camada, o exercício do perfil com `strictCoverage` perdeu uma parte. */
const STRICT_MIN_WORDS = 0.6;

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
/** O número com a seção, quando o livro o imprime assim ("1.5. Dados…"): o item "1.5" tem o rótulo "1.5.", e não o "1." do capítulo. */
const LEAD_SECTION_NUMBER = /^\s*\$?\s*(\d{1,3}\.\d{1,3})\s*[.)]/;
const leadOf = (number: string | null): RegExp => (number !== null && /^\d{1,3}\.\d{1,3}$/.test(number) ? LEAD_SECTION_NUMBER : LEAD_NUMBER);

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
const afterLead = (text: string, lead: RegExp = LEAD_NUMBER): string => text.replace(lead, "");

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
  /**
   * O perfil pede a conta das palavras também no exercício (`metadata.strictCoverage`): o item que atravessa a página é lido em
   * pedaços, e o pedaço que o modelo recusou ("a imagem não contém o item") sai do texto sem deixar rastro — as partes (b) e (c) somem.
   */
  readonly strictCoverage?: boolean;
  /**
   * A equação do livro é imagem, que a camada não lê (`metadata.visionIsSource`, a ANPEC 5ª ed.): as palavras que só a visão traz
   * ("caso contrário" dentro de uma função definida por partes) são a equação, e não invenção. Dígitos e letras seguem conferidos.
   */
  readonly visionIsSource?: boolean;
}

/**
 * Por que a leitura não vale. **Dura** (`soft: false`): não compila, é outro item, juntou itens, inventou ou
 * perdeu texto: a leitura não serve. **Mole** (`soft: true`): o dígito ou a letra não bate com a camada.
 * A camada, aqui, é uma régua torta (o dígito do item vizinho entra, o do expoente empilhado some), e na
 * varredura real cerca de metade das leituras com dígito "trocado" estava certa: a leitura que ficou é um
 * ponto de partida melhor para a revisão que o texto da camada em desordem, e por isso só ganha a marca.
 */
export interface ReadingProblem {
  readonly message: string;
  readonly soft: boolean;
}

const hard = (message: string): ReadingProblem => ({ message, soft: false });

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
export function questionReadingProblem({ ready, reference, number, answerless, strictCoverage, visionIsSource }: DigitalReading): ReadingProblem | null {
  if (ready.trim() === "") return hard("a leitura da visão veio vazia");

  const form = digitalLatexProblem(ready);
  if (form !== null) return hard(`a leitura da visão não compila (${form})`);

  const leadPattern = leadOf(number);
  const lead = leadPattern.exec(ready);
  if (number !== null) {
    if (lead === null) return hard(`a leitura da visão perdeu o número do item (${number}.)`);
    if (lead[1] !== number) return hard(`a leitura da visão começa no item ${lead[1]} e o item é o ${number}: o recorte pegou outro item`);
  }
  const body = afterLead(ready, leadPattern);

  // Um só item: nada de outra linha numerada, nem do "k+1." no meio.
  if (/\n\s*\$?\s*\d{1,3}\s*[.)]\s+\S/.test(body)) return hard("a leitura da visão traz outro item numerado numa linha à parte: o recorte juntou itens");
  const sectioned = leadPattern === LEAD_SECTION_NUMBER;
  const next = number === null ? Number.NaN : Number.parseInt(sectioned ? number.slice(number.indexOf(".") + 1) : number, 10) + 1;
  const nextLabel = sectioned && number !== null ? `${number.slice(0, number.indexOf("."))}\\.${next}` : String(next);
  if (Number.isFinite(next) && new RegExp(`(?:^|[\\s$])${nextLabel}\\s*\\.\\s+(?=\\S)`).test(body)) {
    return hard(`a leitura da visão traz também o item ${next}: o recorte juntou itens`);
  }
  if (answerless && ANSWER_MARK.test(body)) return hard('a leitura da visão traz um "R.", e o livro não imprime a resposta no item: é invenção');

  // A leitura se parece com a página: só quando a camada tem o que comparar.
  const page = afterLead(referenceOf(reference), leadPattern);
  const pageChars = charsOf(page);
  if (pageChars.length < MIN_TOKENS) return null;
  const readChars = charsOf(body);
  // O conflito de dígitos é a única trava mole: fica para o fim, depois das duras.
  const conflict = digitConflict(pageChars, readChars, true);
  const coverage = 1 - minus(pageChars, readChars).length / pageChars.length;
  if (coverage < DIGITAL_MIN_COVERAGE) {
    return hard(`a leitura da visão tem só ${Math.round(coverage * 100)}% dos dígitos e letras que a página tem neste item: pode ser outro item`);
  }
  if (strictCoverage === true) {
    const pageWords = wordsOf(page);
    const words = wordCoverage(pageWords, wordsOf(body));
    if (pageWords.length >= 10 && words < STRICT_MIN_WORDS) return hard(`a leitura da visão perdeu texto do item (só ${Math.round(words * 100)}% das palavras da página): uma parte do enunciado ficou de fora`);
  }
  const newWords = minus(wordsOf(body), wordsOf(page));
  if (visionIsSource !== true && newWords.length > MAX_NEW_WORDS) {
    return hard(`a leitura da visão tem palavras que a página não tem neste item (${newWords.slice(0, 4).join(", ")}): texto inventado`);
  }
  const length = (text: string): number => text.replace(/\\[A-Za-z]+|[\s{}$\\^_]/g, "").length;
  if (length(page) >= 15 && length(body) > 3 * length(page) + 80) return hard("a leitura da visão é muito maior que o texto do item: texto inventado");
  return conflict === null ? null : { message: conflict, soft: true };
}

/**
 * Por que a leitura da visão não vale para o trecho de **teoria**, ou `null` quando passa: o LaTeX não
 * compila, ela é uma frase do modelo ("a imagem está vazia"), perdeu a prosa da página, ou troca
 * dígitos. A teoria tem a camada mais completa que o exercício e a visão lê só a faixa que a
 * geometria não explicou: palavras a mais são a prosa do entorno, e por isso não contam.
 */
export function contentReadingProblem({ ready, reference }: DigitalReading): ReadingProblem | null {
  if (ready.trim() === "") return hard("a leitura da visão veio vazia");

  const form = digitalLatexProblem(ready);
  if (form !== null) return hard(`a leitura da visão não compila (${form})`);
  if (META_TEXT.test(ready) && !META_TEXT.test(reference.text)) return hard("a leitura da visão é uma frase do modelo, não o texto da página");

  const page = referenceOf(reference);
  const pageChars = charsOf(page);
  if (pageChars.length < MIN_TOKENS) return null;
  const readChars = charsOf(ready);
  const conflict = digitConflict(pageChars, readChars);
  const pageWords = wordsOf(page);
  if (pageWords.length >= 4) {
    const coverage = wordCoverage(pageWords, wordsOf(ready));
    if (coverage < DIGITAL_MIN_WORDS) return hard(`a leitura da visão perdeu texto da página (só ${Math.round(coverage * 100)}% das palavras)`);
  }
  return conflict === null ? null : { message: conflict, soft: true };
}
