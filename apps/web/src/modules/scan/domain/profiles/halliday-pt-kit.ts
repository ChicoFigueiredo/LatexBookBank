import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { DraftItem } from "../capture-profile";
import { dehyphenate, flowText } from "./estat-kit-morgado-ross";

/**
 * O que os livros de Física escaneados (Halliday, com camada de OCR ou com o OCR do app) têm em comum: a camada acerta as
 * **palavras** e erra a **matemática** (`6,37 X 106 m` é `6,37 × 10^6 m`, o `m/s2` perde o expoente, o `Δx` vira `.Ó.X`).
 * Em Física quase todo enunciado tem um número com unidade, então a regra de visão é mais larga que a da Álgebra Linear:
 *
 *  - o exercício, o teste, o exemplo e a resposta vão **sempre** à visão (o texto da camada serve à estrutura);
 *  - a teoria (o parágrafo) vai à visão quando a camada traz sinal de matemática: símbolo, relação, número fora de referência
 *    ("Fig. 2-3", "Eq. 4-1", "Tabela 1-5" não contam), letra solta que não é palavra, letra e algarismo colados.
 */

const SYMBOL = /[∫∑∏√∞≤≥≠≈≡±∓×÷∂∇∈∝∆Δ°′″µμ²³¹⁰⁻·•¥¢£¤¦¬−¯‖⎯�αβγδεζηθικλνξπρστυφχψωΓΘΛΞΠΣΦΨΩ→←↔⇒]/u;
const RELATION = /[=<>^_~|{}\\[\]+*]/;
const REFERENCE = /\b(?:Fig(?:s)?\.?|Figuras?|Eqs?\.?|Equações|Equação|Tabelas?|Seção|Seções|Capítulos?|Cap\.|Exemplos?|Problemas?|Perguntas?|Apêndices?|Testes?|Teste|p\.|pp\.)\s*[A-Z]?\d+(?:\s?[-–.]\s?\d+)?(?:\s?[a-z]\b)?(?:\s*(?:,|e|a|ou)\s*\d+(?:\s?[-–.]\s?\d+)?)*/giu;
const FILLER_NUMBERS = /\b(?:um|dois|três)\b/giu;
/** Variável solta: uma letra que não é palavra do português ("a", "e", "o" são; "A" e "O" no começo de frase também). */
const LONE_LETTER = /(?<![\p{L}\d'’-])[B-DF-NP-Zb-df-np-z](?![\p{L}\d'’])/u;
const LETTER_DIGIT = /(?<![\p{L}\d])[A-Za-z]{1,2}\d+(?![\p{L}\d])|\d[A-Za-zµμ](?![\p{L}\d])/u;
const FUNCTION = /(?<![\p{L}])\p{L}\(\s*[\p{L}\d]/u;

/** Os sinais de que a camada de OCR **não representa** a matemática do texto; vazio é prosa. */
export function mathSignalsFis(text: string): readonly string[] {
  const plain = text.replace(REFERENCE, " ").replace(FILLER_NUMBERS, " ").replace(/\(\s?[a-z]\s?\)/g, " ").normalize("NFC");
  const reasons: string[] = [];
  if (SYMBOL.test(plain)) reasons.push("symbol");
  if (RELATION.test(plain)) reasons.push("relation");
  if (/\d/.test(plain)) reasons.push("number");
  if (FUNCTION.test(plain)) reasons.push("function");
  if (LONE_LETTER.test(plain)) reasons.push("variable");
  if (LETTER_DIGIT.test(plain)) reasons.push("index");
  return reasons;
}

/** O texto da camada como prosa de LaTeX (só vale quando não há sinal de matemática). */
export const fisText = (text: string): string => escapeLatexText(flowText(dehyphenate(text)));

const ALWAYS = new Set(["EXERCISE", "EXAMPLE", "ITEM"]);
const BY_SIGNAL = new Set(["CONTENT"]);

/**
 * Aplica o critério de visão a um item: decide `needsMath`, o `latex` da camada (só quando é prosa) e o prompt de visão.
 * `extra` são os sinais geométricos (a fórmula em destaque que a camada não tem).
 */
export function fisItem(draft: DraftItem, prompt: string, extra: readonly string[] = []): DraftItem {
  if (!ALWAYS.has(draft.kind) && !BY_SIGNAL.has(draft.kind)) return draft;
  const text = dehyphenate(draft.text);
  const reasons = ALWAYS.has(draft.kind) ? ["all"] : [...mathSignalsFis(flowText(text)), ...extra];
  const needsMath = reasons.length > 0;
  return {
    ...draft,
    text,
    needsMath,
    latex: needsMath ? null : escapeLatexText(flowText(text)),
    evidence: needsMath ? [...draft.evidence, `vision: ${reasons[0] === "all" ? "physics items always go to vision" : `the OCR layer has math signals (${reasons.join(", ")})`}`] : draft.evidence,
    metadata: {
      ...draft.metadata,
      ...(needsMath ? { visionPrompt: prompt, visionReasons: [...reasons] } : {}),
    },
  };
}
