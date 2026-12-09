import { CUT_SYMBOL, MAPSTO_BAR, NOT_SLASH } from "../elon-symbols";
import type { PageModel, TextSpan } from "../page";
import { composeSpacingAccents, endsWithSpacingAccent } from "../text";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { dedupe } from "./algebra-layout";

/**
 * A leitura de uma página dos livros de Análise do Elon Lages Lima (Análise Real e Curso de Análise), PDFs de LaTeX
 * (dvips + Ghostscript, fontes Computer Modern e Times) de 453×652 pt.
 *
 * O que o pdf.js entrega e este arquivo conserta, antes de qualquer perfil olhar a página:
 *
 * - **O acento vem solto, antes da letra**, e às vezes no fim do trecho anterior: "no¸" + "c˜" + "oes" é "noções".
 *   O acento é composto com a letra (também entre trechos), e a conta e o texto passam a ter "ç", "ã", "é".
 * - **O "\not"** (a barra que corta um símbolo) é um glifo à parte (CMSY "6", ou a barra "/" do CMMI) que cai em cima do
 *   "=" ou do "∈": vira "≠" e "∉". Sem símbolo para cortar, vira o marcador de ilegível e a visão lê o trecho.
 * - O cabeçalho corrente (número da página, título da seção, "Cap. N") fica a 42 pt do topo: não é corpo.
 */

export const HEADER_BASELINE = 50;

const sameLine = (a: TextSpan, b: TextSpan): boolean => Math.abs(a.baseline - b.baseline) <= 4;

/** Compõe os acentos soltos dentro de cada trecho e entre um trecho e o seguinte (o acento no fim de um é da letra do outro). */
/**
 * O espaço entre a letra e o acento solto ("n ´" + "umero"): é do pdf.js, e não do livro, quando o que vem antes não é uma
 * palavra inteira. "a ´ultima" e "isto ´e" têm o espaço de verdade; "n ´umero" e "ent ˜ao" não.
 */
function midWord(stem: string, nextText: string, accent: string): boolean {
  const m = /(\p{L}+)\s+$/u.exec(stem);
  if (!m) return false;
  const token = m[1]!;
  const word = composeSpacingAccents(`${accent}${/^\s*(\p{L}*)/u.exec(nextText)?.[1] ?? ""}`);
  // A palavra que o acento abre sozinha ("é", "às", "única", "última", "índice", "ângulo", "área"): o espaço antes dela é de verdade.
  if (/^(?:[éà]$|às$|ú(?=nic|ltim|til|teis)|í(?=ndic|mpar|ntim)|â(?=ngul)|á(?=rea|lgebr|cid)|ó(?=tim|bvi|rbit|rg)|ê(?=nfase)|é(?=poca|tic))/iu.test(word)) return false;
  if (token.length === 1) return !/^[aeoAEO]$/.test(token);
  // O acento agudo no "a" ("ser" + "´a" de "será", "est" + "´a"), e o til ("ser" + "˜ao"): nenhuma palavra começa assim.
  if (token.length >= 3) return true;
  return /[^aeiouáéíóúâêôãõç]$/i.test(token);
}

/** A cedilha que vem depois do "c", em outro trecho ("Observac" + "¸ ˜"): fica junto do "c" que termina onde ela começa. */
function attachCedilla(out: TextSpan[], span: TextSpan): string {
  if (!/^\s*¸/.test(span.text)) return span.text;
  for (let k = out.length - 1; k >= 0; k--) {
    const prev = out[k]!;
    if (prev.text.trim() === "" || !/[cC]\s*$/.test(prev.text) || !sameLine(prev, span) || Math.abs(prev.x1 - span.x0) > Math.max(8, prev.size * 0.55)) continue;
    out[k] = { ...prev, text: `${prev.text.trimEnd()}̧`.normalize("NFC") };
    return span.text.replace(/^(\s*)¸\s*/, "$1");
  }
  return span.text;
}

export function composeAccents(spans: readonly TextSpan[]): TextSpan[] {
  const out: TextSpan[] = [];
  let pending: string | null = null;
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]!;
    let text: string = pending === null ? attachCedilla(out, span) : span.text;
    let x1 = span.x1;
    if (pending !== null) {
      const first = /^\s*/.exec(text)![0].length;
      if (text.trim() === "") {
        out.push(span);
        continue;
      }
      text = text.slice(0, first) + pending + text.slice(first);
      pending = null;
    }
    // O acento no fim do trecho é da letra do trecho seguinte: sai daqui e leva a sua largura (senão a letra anterior
    // passa para depois da acentuada na ordem de x).
    if (endsWithSpacingAccent(text)) {
      const end: string = text.trimEnd();
      const width = (span.x1 - span.x0) / Math.max(1, span.text.length);
      pending = end.slice(-1);
      const next = spans.slice(index + 1).find((t) => t.text.trim() !== "" && sameLine(span, t));
      const stem = end.slice(0, -1);
      text = (midWord(stem, next?.text ?? "", pending) ? stem.trimEnd() : stem) + text.slice(end.length);
      x1 = Math.max(span.x0 + 0.1, next !== undefined && next.x0 > span.x0 ? Math.min(span.x1, next.x0) : span.x1 - width);
    }
    out.push({ ...span, x1, text: composeSpacingAccents(text) });
  }
  return out;
}

/** O "\not" junto ao símbolo que ele corta: o "6" do CMSY e a barra "/" do CMMI (o "∉" de `\notin`). */
function mergeNotSlash(spans: readonly TextSpan[]): TextSpan[] {
  const result: TextSpan[] = [...spans];
  const drop = new Set<number>();
  const cutOf = (text: string): string | undefined => CUT_SYMBOL[text.trim().charAt(0)];
  for (let i = 0; i < result.length; i++) {
    const s = result[i]!;
    if (drop.has(i)) continue;
    const isNot = s.text === NOT_SLASH;
    // A barra do `\notin` é o "/" do CMMI, no fim do trecho (ou sozinho), logo antes do símbolo que ela corta.
    const slash = /^CMMI/.test(s.fontName) && /\/\s*$/.test(s.text) && s.x1 - s.x0 < 30;
    if (!isNot && !slash) continue;
    let j = i + 1;
    while (j < result.length && (drop.has(j) || result[j]!.text.trim() === "")) j++;
    const t = result[j];
    const near = t !== undefined && sameLine(s, t) && cutOf(t.text) !== undefined && Math.abs(t.x0 - (isNot ? s.x0 : s.x1)) <= 7;
    if (near && t !== undefined) {
      const lead = /^\s*/.exec(t.text)![0].length;
      result[j] = { ...t, text: t.text.slice(0, lead) + cutOf(t.text) + t.text.slice(lead + 1) };
      if (isNot) drop.add(i);
      else result[i] = { ...s, text: s.text.replace(/\/\s*$/, ""), x1: Math.max(s.x0 + 0.1, s.x1 - 4) };
    } else if (isNot) {
      result[i] = { ...s, text: UNREADABLE_SYMBOL };
    }
  }
  return result.filter((_, index) => !drop.has(index));
}

/** A barra do `\mapsto` (CMSY "7") e a seta "→" que ela cobre, no mesmo lugar, viram um "↦" só. */
function mergeMapsto(spans: readonly TextSpan[]): TextSpan[] {
  const result: TextSpan[] = [...spans];
  const drop = new Set<number>();
  result.forEach((s, i) => {
    if (s.text.trim() !== MAPSTO_BAR) return;
    const j = result.findIndex((t, k) => k !== i && !drop.has(k) && t.text.trim() === "→" && sameLine(s, t) && Math.abs(t.x0 - s.x0) <= 4);
    if (j < 0) return;
    result[j] = { ...result[j]!, text: result[j]!.text.replace("→", MAPSTO_BAR) };
    drop.add(i);
  });
  return result.filter((_, i) => !drop.has(i));
}

export interface ElonPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** Os trechos do corpo, com os acentos compostos e o "\not" resolvido, sem o cabeçalho. */
  readonly spans: readonly TextSpan[];
  /** O cabeçalho corrente (a faixa do topo), na ordem de leitura. */
  readonly header: readonly TextSpan[];
}

export function readElonPage(page: PageModel, headerBaseline: number = HEADER_BASELINE): ElonPage {
  const ordered: TextSpan[] = [];
  for (const line of page.lines) ordered.push(...composeAccents(line.spans));
  const all = mergeMapsto(mergeNotSlash(dedupe(ordered)));
  return {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    spans: all.filter((s) => s.baseline >= headerBaseline),
    header: all.filter((s) => s.baseline < headerBaseline),
  };
}

/**
 * O hífen de "tem-se", "não-vazio" é o "-" do texto, e a conta o lê como menos entre duas palavras ("tem $-$ se"). O
 * menos de verdade do livro (CMSY) vem como "−", e fica como está. E o "Dê" que perde a colagem do acento.
 */
export const fixHyphens = (text: string): string =>
  text
    .replace(/(\p{L}) ?\$-\$ ?(?=\p{L})/gu, "$1-")
    .replace(/(\p{L}) - (?=\p{L})/gu, "$1-")
    .replace(/\bD ê\b/g, "Dê");
