import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";

import { modelLatex, withLatexSymbols } from "./approval-latex";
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
 * 4. são vários itens: um "k+1." no meio, ou mais de um "R." — e um "R." num bloco que não imprime respostas.
 *
 * Falhou: o item vai para a revisão com o motivo (tag `captura-revisar` e "Com problema"), o texto
 * usado é o do OCR — o melhor disponível, escapado, que compila — e a saída da visão fica guardada.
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

/** O OCR do item sem o número do começo ("14. De 180°…" → "De 180°…"). */
const withoutLead = (text: string, number: string | null): string =>
  number === null ? text : text.replace(new RegExp(`^\\s*${number}\\s*[.,)]\\s*`), "");

/**
 * Por que este reconhecimento não vale para este item, ou `null` quando passa. `ocr` é o texto do
 * mesmo recorte na camada do OCR (vazio no item que a grade deu pela posição), e `number` é o número
 * do item no perfil.
 */
export function captureProblem(latex: string, ocr: string, number: string | null, answerless = false): string | null {
  const ready = withLatexSymbols(modelLatex(latex)).trim();
  if (ready === "") return "o reconhecimento veio vazio";

  // 1. Forma: o que não compila nunca entra.
  const form = latexProblem(ready);
  if (form !== null) return `o reconhecimento não compila (${form})`;

  // 3. O número do item, no começo e igual ao do perfil.
  const lead = /^\s*\$?\s*(\d{1,3})\s*[.)]/.exec(ready);
  if (number !== null) {
    if (lead === null) return `o reconhecimento perdeu o número do item (${number}.)`;
    if (lead[1] !== number) return `o reconhecimento começa no item ${lead[1]} e o item é o ${number}: o recorte pegou outro item, ou o número está errado`;
  }

  // 4. Um só item: nada de "k+1." no meio, nem dois "R.".
  const body = ready.slice(lead?.[0].length ?? 0);
  const next = number === null ? null : Number.parseInt(number, 10) + 1;
  if (next !== null && Number.isFinite(next) && new RegExp(`(?:^|[\\s$])${next}\\s*\\.\\s+(?=\\S)`, "m").test(body)) {
    return `o reconhecimento traz também o item ${next}: o recorte juntou itens`;
  }
  const marks = body.match(/(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/g) ?? [];
  if (marks.length >= 2) return `o reconhecimento tem ${marks.length} respostas "R.": são vários itens`;
  // O bloco que não imprime respostas: o "R." que o modelo escreve nele é invenção (a resposta é a conta resolvida).
  if (answerless && marks.length >= 1) return 'o bloco não tem respostas impressas e o reconhecimento escreveu um "R."';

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

/**
 * Aplica as travas ao item do perfil que as pede (`metadata.captureGuard`). O que a pessoa revisou
 * vale como ela deixou; o reconhecimento que falha é descartado **só aqui** — o item guardado não
 * muda — e o texto do OCR entra no lugar.
 */
export function guardCapture(item: ScanItem): GuardedCapture {
  if (item.metadata["captureGuard"] === undefined) return { item, problems: [] };
  if (item.reviewedLatex !== null || item.reviewedText !== null) return { item, problems: [] };
  const problems: string[] = [];
  const review = item.metadata["captureReview"];
  if (typeof review === "string" && review !== "") problems.push(review);
  if (item.mathResult === null) {
    if (item.metadata["captureNeedsVision"] !== undefined) problems.push("o item não tem texto do OCR nem reconhecimento: a célula pode estar vazia, confira");
    return { item, problems };
  }
  const problem = captureProblem(item.mathResult.latex, item.text, item.number, item.metadata["answerless"] === 1);
  if (problem === null) return { item, problems };
  return { item: { ...item, mathResult: null }, problems: [...problems, `${problem}; entrou o texto do OCR`] };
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
