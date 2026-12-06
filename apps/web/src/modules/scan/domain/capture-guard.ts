import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";

import { guardDigital, guardGeometria, modelLatex, splitBookAnswer, withLatexSymbols } from "./approval-latex";
import { isDigitalBook } from "./digital-capture-guard";
import { isGeometriaBook } from "./geometria-capture-guard";
import { latexProblem } from "./latex-guard";
import type { ScanItem } from "./scan-item";

/**
 * As travas da saída da visão no livro de **itens curtos** (a *Aritmética* de Baldor): o que nunca
 * vira o enunciado de uma questão sem alguém olhar.
 *
 * O modelo lê o recorte de um item e, com o recorte errado ou difícil, faz outra coisa: junta o item
 * vizinho, copia o OCR bruto, perde o número, inventa uma pergunta ("¿Cuánto le queda?") ou uma
 * fórmula ("a_n = a_1 + (n−1)r") onde o recorte tinha quatro raízes. Nada disso é erro de rede. As
 * travas valem na hora de **usar** o reconhecimento — também o que já está guardado, sem chamar a IA
 * de novo, o mesmo padrão de `latex-guard.ts` e `resolution-latex.ts` — e dizem o motivo em palavras:
 *
 * 1. o LaTeX não compila (`latexProblem`);
 * 2. o reconhecimento não se parece com o OCR do **mesmo recorte**: poucos dos números (ou das
 *    palavras) que o OCR leu aparecem nele, ou ele é muito maior que a camada;
 * 3. o número do item não está no começo, ou é outro que o do perfil;
 * 4. são vários itens: um "k+1." no meio, ou mais de um "R." — e o "R." que é cópia do enunciado, ou
 *    que, num bloco sem respostas impressas, aparece só em minoria dos itens (invenção da visão).
 *
 * Falhou: o item vai para a revisão com o motivo (tag `captura-revisar` e "Com problema"), o texto
 * usado é o do OCR — o melhor disponível, escapado, que compila — e a saída da visão fica guardada.
 *
 * O livro digital (a *Álgebra*) tem a sua, em `digital-capture-guard.ts`: o PDF tem texto de verdade, e a
 * régua da leitura da visão é a camada, não um OCR.
 *
 * Duas travas olham o que **ficou** no fim, e não a visão: o enunciado vazio (ou só o número), em
 * `withBookParts`, e o texto do OCR com sinais de fração ou símbolo estragado, quando é só ele que o
 * item tem (`ocrDamage`).
 */

/** A tag que a aprovação põe na questão cuja captura precisa de revisão. */
export const CAPTURE_REVIEW_TAG = "captura-revisar";

/** Abaixo desta fração dos números (ou das palavras) do OCR no reconhecimento, ele é suspeito. */
export const CAPTURE_MIN_SHARED = 0.4;
/** O mínimo de números (ou de palavras) do OCR para a comparação valer: menos que isso é ruído. */
const MIN_TOKENS = 3;

const numbersOf = (text: string): string[] => text.match(/\d+/g) ?? [];

const wordsOf = (text: string): string[] =>
  (text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((word) => word !== "cdot");

/** A fração dos termos do OCR que o reconhecimento também tem (cada um conta uma vez). */
function shared(ocr: readonly string[], recognized: readonly string[]): number {
  const bag = new Map<string, number>();
  for (const token of recognized) bag.set(token, (bag.get(token) ?? 0) + 1);
  let found = 0;
  for (const token of ocr) {
    const left = bag.get(token) ?? 0;
    if (left > 0) {
      found++;
      bag.set(token, left - 1);
    }
  }
  return ocr.length === 0 ? 1 : found / ocr.length;
}

/** O que a visão leu num bloco: quantos itens, e em quantos deles há um "R.". */
export interface BlockReading {
  readonly read: number;
  readonly withAnswer: number;
}

/** O "R." que o reconhecimento traz, do jeito que a trava 4 os conta. */
const ANSWER_MARK = /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/g;

/** O reconhecimento pronto para uso: o LaTeX com símbolos, o número do começo e o que vem depois dele. */
function readyBody(latex: string): { readonly ready: string; readonly lead: RegExpExecArray | null; readonly body: string } {
  const ready = withLatexSymbols(modelLatex(latex)).trim();
  const lead = /^\s*\$?\s*(\d{1,3})\s*[.)]/.exec(ready);
  return { ready, lead, body: ready.slice(lead?.[0].length ?? 0) };
}

/**
 * Quantos itens de cada bloco a visão leu, e em quantos há um "R.": é o que diz se o bloco imprime
 * respostas de fato. Vale o que está guardado; o item revisado à mão fica de fora. A chave é o pai.
 */
export function blockReadings(items: readonly ScanItem[]): ReadonlyMap<string, BlockReading> {
  const blocks = new Map<string, { read: number; withAnswer: number }>();
  for (const item of items) {
    if (item.kind !== "QUESTION" || item.parentKey === null || item.metadata["captureGuard"] === undefined) continue;
    if (item.mathResult === null || item.reviewedLatex !== null || item.reviewedText !== null) continue;
    const block = blocks.get(item.parentKey) ?? { read: 0, withAnswer: 0 };
    block.read++;
    if ((readyBody(item.mathResult.latex).body.match(ANSWER_MARK) ?? []).length > 0) block.withAnswer++;
    blocks.set(item.parentKey, block);
  }
  return blocks;
}

/**
 * A forma de comparar a resposta com o enunciado: sem `$`, espaços, `~`, `\text` nem o ponto final, e
 * **com** os sinais e parênteses, porque "(c + d) − (m + n)" e "c + d − m − n" são coisas diferentes.
 */
const squash = (value: string): string =>
  value
    .normalize("NFC")
    .toLowerCase()
    .replace(/\\(?:text|mathrm|mathbf|textbf)\b|\\[,;:! ]|[$~\s]/g, "")
    .replace(/[.;]+$/, "");

/** O OCR do item sem o número do começo ("14. De 180°…" → "De 180°…"). */
const withoutLead = (text: string, number: string | null): string =>
  number === null ? text : text.replace(new RegExp(`^\\s*${number}\\s*[.,)]\\s*`), "");

/**
 * Por que este reconhecimento não vale para este item, ou `null` quando passa. `ocr` é o texto do
 * mesmo recorte na camada do OCR (vazio no item que a grade deu pela posição), e `number` é o número
 * do item no perfil.
 */
export function captureProblem(
  latex: string,
  ocr: string,
  number: string | null,
  answerless = false,
  block: BlockReading | null = null,
): string | null {
  const { ready, lead, body } = readyBody(latex);
  if (ready === "") return "o reconhecimento veio vazio";

  // 1. Forma: o que não compila nunca entra.
  const form = latexProblem(ready);
  if (form !== null) return `o reconhecimento não compila (${form})`;

  // 3. O número do item, no começo e igual ao do perfil.
  if (number !== null) {
    if (lead === null) return `o reconhecimento perdeu o número do item (${number}.)`;
    if (lead[1] !== number) return `o reconhecimento começa no item ${lead[1]} e o item é o ${number}: o recorte pegou outro item, ou o número está errado`;
  }

  // 4. Um só item: nada de "k+1." no meio, nem dois "R.".
  const next = number === null ? null : Number.parseInt(number, 10) + 1;
  if (next !== null && Number.isFinite(next) && new RegExp(`(?:^|[\\s$])${next}\\s*\\.\\s+(?=\\S)`, "m").test(body)) {
    return `o reconhecimento traz também o item ${next}: o recorte juntou itens`;
  }
  const marks = body.match(ANSWER_MARK) ?? [];
  if (marks.length >= 2) return `o reconhecimento tem ${marks.length} respostas "R.": são vários itens`;
  if (marks.length === 1) {
    /*
      O "R." só é invenção quando a visão o tirou do enunciado ou de um bloco que não imprime
      respostas. Vários blocos que o perfil marcou `answerless` imprimem respostas de fato, e ali
      o "R." lido é o certo: não se descarta a visão por ele.
    */
    const split = splitBookAnswer(ready);
    const answer = split === null ? "" : squash(split.answer);
    const statement = split === null ? "" : squash(withoutLead(split.statement, number));
    if (answer !== "" && answer === statement) return 'o "R." repete o enunciado inteiro: é cópia do item, não resposta';
    if (answerless) {
      if (answer.length >= 3 && statement.includes(answer)) return 'o bloco não tem respostas impressas e o "R." repete um pedaço do enunciado';
      if (block !== null && block.read - block.withAnswer > block.withAnswer) {
        return `o bloco não imprime respostas (só ${block.withAnswer} dos ${block.read} itens que a visão leu nele têm "R.") e o reconhecimento escreveu um "R."`;
      }
    }
  }

  // 2. Semelhança com o OCR do mesmo recorte.
  const plain = withoutLead(ocr, number);
  const ocrNumbers = numbersOf(plain);
  if (ocrNumbers.length >= MIN_TOKENS) {
    const ratio = shared(ocrNumbers, numbersOf(body));
    if (ratio < CAPTURE_MIN_SHARED) return `o reconhecimento tem só ${Math.round(ratio * 100)}% dos números que o OCR leu no mesmo recorte: pode ser outro item ou invenção`;
  }
  const ocrWords = wordsOf(plain);
  if (ocrWords.length >= MIN_TOKENS) {
    const ratio = shared(ocrWords, wordsOf(body));
    if (ratio < CAPTURE_MIN_SHARED) return `o reconhecimento tem só ${Math.round(ratio * 100)}% das palavras que o OCR leu no mesmo recorte: pode ser outro item ou invenção`;
  }
  const strip = (value: string): number => value.replace(/\\[A-Za-z]+|[\s{}$\\^_]/g, "").length;
  if (strip(plain) >= 15 && strip(body) > 3 * strip(plain) + 80) return "o reconhecimento é muito maior que o texto do recorte: texto inventado";
  return null;
}

export interface GuardedCapture {
  /** O item como a aprovação deve usá-lo: sem o reconhecimento que não passou nas travas. */
  readonly item: ScanItem;
  /** Por que o item vai para a revisão, uma frase por motivo; vazio quando passou. */
  readonly problems: readonly string[];
}

/** Os sinais de que o OCR estragou uma fração ou um símbolo; cada um com o nome que vai ao motivo. */
const OCR_DAMAGE: ReadonlyArray<readonly [label: string, test: RegExp]> = [
  // O dígito colado ao que era um símbolo: "1“" (1º), "5'" , "24:", "3*".
  ["dígito colado a símbolo estragado", /\d(?:[íÍ*'’‘"”“]|:(?=\s|$)|:[^\d\s]|\?(?=\S))/],
  // "R." com nada depois, ou com lixo (letras e dígitos embaralhados, pontuação solta).
  ["resposta \"R.\" vazia ou com lixo", /(?:^|[\s—–-])R\s?\.?\s*(?:$|[:;|>*'"“”’]|[A-Za-z]*\d[A-Za-z]+\d|\d+[A-Za-zÍí]{2,}\d?|[A-Za-z]+\d{2,}[A-Za-z])/m],
  // Um número misto que perdeu a fração: "5 317".
  ["número partido (\"5 317\")", /(?<![\d,.])\d{1,2} \d{3}(?![\d,])/],
  // A fração que virou uma letra ou símbolo solto entre os artigos: "los : de", "los í de", "en E de".
  ["letra ou símbolo solto entre artigos", /\b(?:los|las|el|la|en|con|por|a)\s+(?:[^\s\p{L}\p{N}.,;()¿?¡!%$/-]|(?!(?:el|la|de|en|un|es|se|su|al|lo|le|ni|no|mi|tu|ya|si|me|te)\b)\p{L}{1,2}(?![\p{L}\p{N}]))\s+(?:de|del)\b/u],
  // A sigla de duas letras no meio da frase que não é um numeral romano nem "CD": "a AL slyel".
  ["sigla solta no meio da frase", /\b[a-zñ]{1,4}\s+(?!(?:[IVXLCDM]{2})\b)(?!CD\b)[A-Z]{2}\s+[a-zñ]{2,}/],
];

/** A conta de letras e dígitos colados no meio de somas: "m+q9+p", "p+0g=". */
const GLUED_OPERAND = /^(?:[A-Za-z]\d|\d[A-Za-z])$/;
const OPERAND_CHAIN = /(?:[A-Za-z0-9]+\s*[+=]\s*){3,}[A-Za-z0-9]+/g;

/**
 * Os sinais de fração ou símbolo estragado no texto do OCR, ou `null` quando não há. Só vale quando o
 * OCR é tudo o que o item tem: com a visão, quem manda é o reconhecimento.
 */
export function ocrDamage(text: string, number: string | null): string | null {
  const plain = withoutLead(text, number);
  if (plain.trim() === "") return null;
  const labels = OCR_DAMAGE.filter(([, test]) => test.test(plain)).map(([label]) => label);
  const chains = plain.match(OPERAND_CHAIN) ?? [];
  if (chains.some((chain) => chain.split(/\s*[+=]\s*/).some((operand) => GLUED_OPERAND.test(operand)))) labels.push("letra e dígito colados numa expressão");
  return labels.length === 0 ? null : `o texto do OCR tem sinais de fração ou símbolo estragado (${labels.join("; ")}): confira`;
}

/**
 * Aplica as travas ao item do perfil que as pede (`metadata.captureGuard`). O que a pessoa revisou
 * vale como ela deixou; o reconhecimento que falha é descartado **só aqui** — o item guardado não
 * muda — e o texto do OCR entra no lugar. `block` é o que a visão leu no bloco do item (`blockReadings`).
 */
export function guardCapture(item: ScanItem, block: BlockReading | null = null): GuardedCapture {
  // A Geometría (escaneado, OCR de lixo) corta o que a visão inventou além do recorte, em vez de descartar a leitura.
  if (isGeometriaBook(item.metadata)) return guardGeometria(item);
  // O livro digital (Álgebra) tem a trava própria, que compara a leitura com o texto de verdade do PDF.
  if (isDigitalBook(item.metadata)) return guardDigital(item);
  if (item.metadata["captureGuard"] === undefined) return { item, problems: [] };
  if (item.reviewedLatex !== null || item.reviewedText !== null) return { item, problems: [] };
  const problems: string[] = [];
  const review = item.metadata["captureReview"];
  if (typeof review === "string" && review !== "") problems.push(review);
  if (item.mathResult === null) {
    if (item.metadata["captureNeedsVision"] !== undefined) problems.push("o item não tem texto do OCR nem reconhecimento: a célula pode estar vazia, confira");
    const damage = ocrDamage(item.text, item.number);
    if (damage !== null) problems.push(damage);
    return { item, problems };
  }
  const problem = captureProblem(item.mathResult.latex, item.text, item.number, item.metadata["answerless"] === 1, block);
  if (problem === null) return { item, problems };
  // A visão não passou: o que entra é o OCR, e ele também pode estar estragado.
  const damage = ocrDamage(item.text, item.number);
  return {
    item: { ...item, mathResult: null },
    problems: [...problems, `${problem}; entrou o texto do OCR`, ...(damage === null ? [] : [damage])],
  };
}

/** A marca que dura: a tag `captura-revisar`, "Com problema" e o motivo na história de revisões. */
export function captureMarks(problems: readonly string[], base: SubquestionMarks | null): SubquestionMarks {
  const note = `A revisar a captura: ${problems.join("; ")}`;
  return {
    tags: [...(base?.tags ?? []), CAPTURE_REVIEW_TAG],
    invalid: true,
    note: base === null ? note : `${base.note}. ${note}`,
  };
}
