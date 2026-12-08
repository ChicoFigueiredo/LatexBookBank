import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";

/**
 * O que os dois livros de Estatística escaneados têm em comum (Morgado e outros, *Análise Combinatória e
 * Probabilidade*; Ross, *Probabilidade: um curso moderno*): PDF escaneado com uma camada de OCR embutida.
 *
 * A camada acerta as **palavras** e erra a **matemática** (a seta de `f : A → B` some, o expoente cai para a
 * linha de baixo, o índice vira outro símbolo). Por isso o texto corrido vem da camada, e a visão lê só o item
 * em que a camada tem sinal de matemática. O critério é `mathSignals`, medido contra a leitura da visão numa
 * amostra (ver RELATORIO.md do ensaio).
 */

/** Símbolo que só aparece em matemática, ou que a camada de OCR devolve no lugar dela. */
const SYMBOL = /[∫∑∏√∞≤≥≠≈≡±∓×÷∂∇∈∉∋⊂⊃⊆⊇∪∩∅∀∃→←↔⇒⇐⇔↦αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ′″°²³¹⁰⁴-⁹₀-₉ℝℕℤℚ−-�]/u;
/** Igualdade, relação, expoente, chave, barra: o que uma frase em português não tem. */
const RELATION = /[=<>^_~|{}\\[\]]/;
/** Conta: "5 x 8", "3/4", "2 + 3", "7 — 2" (o traço longo é o menos do livro). */
const ARITHMETIC = /\d\s*[x×·*+\-−–—/]\s*\d|\d\s*[+\-−–—]\s*[\p{L}(]|[\p{L})]\s*[+−–—]\s*[\d\p{L}(]/u;
/** Fatorial e função: "n!", "f(x)", "P(A)", "C(n, p)". */
const FUNCTION = /\w!|(?<![\p{L}])\p{L}\(\s*[\p{L}\d]/u;
/** Variável solta: uma letra que não é palavra do português ("n elementos", "conjunto B", "x e y"). */
const LONE_LETTER = /(?<![\p{L}\d'’-])[B-DF-NP-Zb-df-hj-np-uw-z](?![\p{L}\d'’])/u;
/** "A", "E", "O" no meio da frase, depois de uma palavra em minúscula: é o conjunto A, não o artigo. */
const MID_SENTENCE_CAPITAL = /\p{Ll}[ ,;]+[AEOY](?=[ ,;.:?)])/u;
/** Letra e algarismo colados: "h2m3", "A1" ("2o grau" e "1a" são ordinais, e saem antes). */
const LETTER_DIGIT = /(?<![\p{L}\d])[A-Za-z]\d+(?![\p{L}\d])|\d[A-Za-z](?![\p{L}\d])/u;
const ORDINAL = /\d[oaºª°]\b/giu;
/** A lacuna que a camada deixa no lugar de uma fração ou fórmula: "é ." / "= ," / "de ?" (a conta caiu do texto). */
const GAP = /(?:(?<![\p{L}])(?:é|são|vale|valem|igual|de|do|da|por|com|para)|=)\s+[.,;:?!]/iu;
/** Ano e intervalo de anos ("1687-1768", "1991-2016"): o hífen entre eles não é menos. */
const YEARS = /\b\d{3,4}\s*[-–]\s*\d{2,4}\b/g;

/**
 * Os sinais de que a camada de OCR **não representa** a matemática do texto. Vazio quer dizer que o texto é
 * prosa: ele fica como a camada o leu, e a visão não é chamada.
 */
export function mathSignals(text: string): readonly string[] {
  const plain = text.replace(ORDINAL, "").replace(YEARS, "").normalize("NFC");
  const reasons: string[] = [];
  if (SYMBOL.test(plain)) reasons.push("símbolo");
  if (RELATION.test(plain)) reasons.push("relação");
  if (ARITHMETIC.test(plain)) reasons.push("conta");
  if (FUNCTION.test(plain)) reasons.push("função");
  if (LONE_LETTER.test(plain) || MID_SENTENCE_CAPITAL.test(plain)) reasons.push("variável");
  if (LETTER_DIGIT.test(plain)) reasons.push("índice");
  if (GAP.test(plain)) reasons.push("lacuna");
  return reasons;
}

/**
 * Junta a palavra que a diagramação quebrou no fim da linha ("diferen-" / "tes"). O hífen que fica diante de
 * maiúscula, de algarismo ou de outro hífen é do texto, e fica.
 */
export function dehyphenate(text: string): string {
  return text.replace(/(\p{Ll})-\n(\p{Ll})/gu, "$1$2");
}

/** O texto de um item sem a quebra de linha: a camada entrega uma linha por linha impressa. */
export const flowText = (text: string): string => dehyphenate(text).replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();

const TEXTUAL = new Set(["EXERCISE", "ITEM", "CONTENT", "EXAMPLE", "SUBSECTION", "QUESTION", "NOTE"]);

/**
 * Aplica o critério de visão a um item: decide `needsMath`, o `latex` da camada (só quando não há sinal) e o
 * prompt de visão. O texto vai sem a quebra de linha da diagramação.
 */
export function withVisionCriterion(draft: DraftItem, prompt: string | null): DraftItem {
  if (!TEXTUAL.has(draft.kind)) return draft;
  const text = dehyphenate(draft.text);
  const reasons = mathSignals(flowText(text));
  const needsMath = reasons.length > 0;
  return {
    ...draft,
    text,
    needsMath,
    latex: needsMath ? null : escapeLatexText(flowText(text)),
    evidence: needsMath ? [...draft.evidence, `visão: a camada de OCR tem sinal de matemática (${reasons.join(", ")})`] : draft.evidence,
    metadata: {
      ...draft.metadata,
      ...(needsMath && prompt ? { visionPrompt: prompt } : {}),
      ...(needsMath ? { visionReasons: [...reasons] } : {}),
    },
  };
}

/** Renomeia as chaves do item e de quem aponta para ele (o pai de uma letra, de uma figura). */
export function rekey(drafts: readonly DraftItem[], keyOf: (draft: DraftItem, parent: DraftItem | null) => string | null): DraftItem[] {
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const renamed = new Map<string, string>();
  const used = new Set<string>();
  const resolve = (draft: DraftItem): string => {
    const known = renamed.get(draft.key);
    if (known !== undefined) return known;
    const parent = draft.parentKey === null ? null : (byKey.get(draft.parentKey) ?? null);
    if (parent) resolve(parent);
    const base = keyOf(draft, parent === null ? null : { ...parent, key: renamed.get(parent.key) ?? parent.key }) ?? draft.key;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    renamed.set(draft.key, key);
    return key;
  };
  for (const draft of drafts) resolve(draft);
  return drafts.map((draft) => ({
    ...draft,
    key: renamed.get(draft.key) ?? draft.key,
    parentKey: draft.parentKey === null ? null : (renamed.get(draft.parentKey) ?? draft.parentKey),
  }));
}

/** A cabeça corrente ("8. Soluções dos Exercícios", o número da página) fica nos 6% de cima da página. */
const HEAD_FRACTION = 0.085;
const FOOT_FRACTION = 0.97;

/** As linhas do corpo da página, na ordem de leitura de coluna única, sem a mobília de cima e de baixo. */
export function bodyLinesOf(page: PageModel): TextLine[] {
  return page.lines
    .filter((line) => line.y0 >= page.height * HEAD_FRACTION && line.y1 <= page.height * FOOT_FRACTION && line.text.trim() !== "")
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

const PAD = 2;

/** O retângulo que cobre as linhas, com uma folga. */
export function blockRect(lines: readonly TextLine[]): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: Math.min(...lines.map((line) => line.x0)) - PAD,
    y0: Math.min(...lines.map((line) => line.y0)) - PAD,
    x1: Math.max(...lines.map((line) => line.x1)) + PAD,
    y1: Math.max(...lines.map((line) => line.y1)) + PAD,
  };
}
