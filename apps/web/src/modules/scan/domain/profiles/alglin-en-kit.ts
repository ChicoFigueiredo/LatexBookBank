import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import type { NormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import type { ProposedRegion } from "../proposal";
import { dehyphenate, flowText } from "./estat-kit-morgado-ross";

/**
 * O que os dois livros de Álgebra Linear em inglês e escaneados têm em comum (Strang, *Linear Algebra and Its
 * Applications*, só imagem, com o OCR do app; Lang, *Linear Algebra*, 3ª ed., escaneado com uma camada de OCR).
 *
 * Como no Morgado e no Ross (ADR 0022): a camada acerta as **palavras** e erra a **matemática**, então a prosa vem da
 * camada e a visão lê o item em que há sinal de matemática. Dois pontos são de álgebra linear em inglês:
 *
 *  - quase todo parágrafo traz uma variável (`V`, `K`, `x`), então o critério de "letra solta" tem de conhecer o inglês
 *    ("a", "A" e "I" são palavras), e os símbolos que o OCR devolve no lugar da matemática (`•••`, `°`, `¥=`) contam;
 *  - a fórmula **em destaque** costuma estar fora da camada (o OCR do Lang a perde, e a do Strang a lê em pedaços): o
 *    vão vertical grande dentro do item, ou entre ele e o próximo, é o sinal, e o recorte da visão é esticado até o
 *    próximo item para levar a fórmula junto (`fillGaps`).
 */

const SYMBOL = /[∫∑∏√∞≤≥≠≈≡±∓×÷∂∇∈∉∋⊂⊃⊆⊇∪∩∅∀∃→←↔⇒⇐⇔↦αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ′″°•·¥¢£¤¦¬−¯‖⎯�]/u;
/** Igualdade, relação, soma, expoente, chave, barra: o que uma frase em inglês não tem. */
const RELATION = /[=<>^_~|{}\\[\]+*]/;
/** Conta: "5 x 8", "3/4", "2 + 3", "7 - 2", "x - y". */
const ARITHMETIC = /\d\s*[x×·*+\-−–—/]\s*\d|\d\s*[+\-−–—/]\s*[\p{L}(]|[\p{L})]\s*[+−–—/]\s*[\d\p{L}(]/u;
/** Função e índice: "f(x)", "L(v)", "A(i, j)". */
const FUNCTION = /(?<![\p{L}])\p{L}\(\s*[\p{L}\d]/u;
/** Variável solta: uma letra que não é palavra do inglês ("a", "A" e "I" são). */
const LONE_LETTER = /(?<![\p{L}\d'’-])[B-HJ-Zb-z](?![\p{L}\d'’])/u;
/** "A" depois de uma palavra em minúscula é a matriz A, não o artigo. */
const MID_SENTENCE_CAPITAL = /\p{Ll}[ ,;]+A(?=[ ,;.:?)])/u;
/** Letra e algarismo colados: "a1", "x2", "e2t" ("2nd" e "1st" são ordinais, e saem antes). */
const LETTER_DIGIT = /(?<![\p{L}\d])[A-Za-z]{1,2}\d+(?![\p{L}\d])|\d[A-Za-z](?![\p{L}\d])/u;
const ORDINAL = /\d(?:st|nd|rd|th)\b/giu;
const YEARS = /\b\d{3,4}\s*[-–]\s*\d{2,4}\b/g;

/**
 * Os sinais de que a camada de OCR **não representa** a matemática do texto. Vazio quer dizer que o texto é prosa:
 * ele fica como a camada o leu, e a visão não é chamada.
 */
export function mathSignalsEn(text: string): readonly string[] {
  const plain = text.replace(ORDINAL, "").replace(YEARS, "").normalize("NFC");
  const reasons: string[] = [];
  if (SYMBOL.test(plain)) reasons.push("symbol");
  if (RELATION.test(plain)) reasons.push("relation");
  if (ARITHMETIC.test(plain)) reasons.push("arithmetic");
  if (FUNCTION.test(plain)) reasons.push("function");
  if (LONE_LETTER.test(plain) || MID_SENTENCE_CAPITAL.test(plain)) reasons.push("variable");
  if (LETTER_DIGIT.test(plain)) reasons.push("index");
  return reasons;
}

const TEXTUAL = new Set(["EXERCISE", "ITEM", "CONTENT", "EXAMPLE", "SUBSECTION", "QUESTION", "NOTE"]);

/** A mediana da distância entre linhas consecutivas da página: a "entrelinha" que a régua do vão usa. */
function pitchOf(page: PageModel): number {
  const ys = [...page.lines].map((line) => line.y0).sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < ys.length; i++) {
    const d = ys[i]! - ys[i - 1]!;
    if (d > 4 && d < 40) deltas.push(d);
  }
  if (deltas.length === 0) return 15;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)]!;
}

/** O vão que só uma fórmula em destaque explica: mais de 2,6 entrelinhas entre uma linha e a seguinte. */
const DISPLAY_GAP = 2.6;
/** Até onde o recorte se estica para baixo, para levar a fórmula em destaque junto (fração da página). */
const MAX_REACH = 0.16;

export interface KitOptions {
  /** Todo item textual vai à visão (o Strang, quando a camada do OCR do app não basta para a prosa). */
  readonly allToVision?: boolean;
}

/**
 * Aplica o critério de visão a um item (ADR 0022, em inglês): decide `needsMath`, o `latex` da camada (só quando não
 * há sinal) e o prompt de visão. `displayGap` é o sinal geométrico da fórmula em destaque, calculado por `fillGaps`.
 */
export function withVisionCriterionEn(draft: DraftItem, prompt: string | null, extra: readonly string[] = [], options: KitOptions = {}): DraftItem {
  if (!TEXTUAL.has(draft.kind)) return draft;
  const text = dehyphenate(draft.text);
  const reasons = [...mathSignalsEn(flowText(text)), ...extra];
  const needsMath = reasons.length > 0 || options.allToVision === true;
  const shown = reasons.length > 0 ? reasons : ["all"];
  return {
    ...draft,
    text,
    needsMath,
    latex: needsMath ? null : escapeLatexText(flowText(text)),
    evidence: needsMath ? [...draft.evidence, `vision: the OCR layer has math signals (${shown.join(", ")})`] : draft.evidence,
    metadata: {
      ...draft.metadata,
      ...(needsMath && prompt ? { visionPrompt: prompt } : {}),
      ...(needsMath ? { visionReasons: [...shown] } : {}),
    },
  };
}

const isNested = (draft: DraftItem, other: DraftItem, byKey: ReadonlyMap<string, DraftItem>): boolean => {
  for (let at: DraftItem | undefined = other; at; at = at.parentKey === null ? undefined : byKey.get(at.parentKey)) {
    if (at.key === draft.key) return true;
  }
  return false;
};

/**
 * Estica o último recorte de cada item textual até o começo do próximo item da mesma página, quando o vão é de
 * uma fórmula em destaque (a fórmula que a camada não tem): sem isto o recorte da visão acabava na linha de cima,
 * e a conta ficava de fora. Devolve também a marca `displayGap` para os itens cujo vão (dentro dele, ou até o
 * próximo) é grande demais para ser parágrafo.
 */
export function fillGaps(drafts: readonly DraftItem[], pages: readonly PageModel[]): { drafts: DraftItem[]; gapped: Set<string> } {
  const pageOf = new Map(pages.map((page) => [page.pageNumber, page]));
  const pitch = new Map(pages.map((page) => [page.pageNumber, pitchOf(page)]));
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const gapped = new Set<string>();

  const out = drafts.map((draft) => {
    if (!TEXTUAL.has(draft.kind) || draft.regions.length === 0 || draft.kind === "ITEM") return draft;
    const regions: ProposedRegion[] = [...draft.regions];
    const last = regions[regions.length - 1]!;
    const page = pageOf.get(last.pageNumber);
    if (!page) return draft;
    const unit = pitch.get(page.pageNumber) ?? 15;

    // O vão dentro do item: entre linhas consecutivas da mesma página.
    const lines = [...draft.lines].filter((line) => line.pageNumber === page.pageNumber).sort((a, b) => a.y0 - b.y0);
    for (let i = 1; i < lines.length; i++) if (lines[i]!.y0 - lines[i - 1]!.y1 > unit * (DISPLAY_GAP - 1)) gapped.add(draft.key);

    // O vão até o próximo item da página.
    const bottom = (last.box.y + last.box.height) * page.height;
    let next = Infinity;
    for (const other of drafts) {
      if (other.key === draft.key || isNested(draft, other, byKey)) continue;
      for (const region of other.regions) {
        if (region.pageNumber !== page.pageNumber) continue;
        const top = region.box.y * page.height;
        if (top >= bottom - 1 && top < next) next = top;
      }
    }
    // Sem item embaixo: a página acaba, e o recorte vai até a linha seguinte da página (ou o limite de alcance).
    const nextLine = page.lines.filter((line) => line.y0 >= bottom - 1 && line.y0 < page.height * 0.96).sort((a, b) => a.y0 - b.y0)[0];
    const limit = Math.min(bottom + page.height * MAX_REACH, nextLine ? nextLine.y0 : page.height * 0.955);
    const target = Math.min(next === Infinity ? limit : next, limit);
    const gap = target - bottom;
    if (gap > unit * (DISPLAY_GAP - 1)) {
      gapped.add(draft.key);
      const y1 = Math.min(page.height, target - 1) / page.height;
      const box: NormalizedBox = { x: last.box.x, y: last.box.y, width: last.box.width, height: Math.max(last.box.height, y1 - last.box.y) };
      regions[regions.length - 1] = { ...last, box };
      return { ...draft, regions };
    }
    return draft;
  });
  return { drafts: out, gapped };
}

const SENTENCE_END = /[.!?]["”’)\]]*\s*$/;

/**
 * O exemplo ou o enunciado que a fórmula em destaque parte ao meio: "Example 1. Let V = K^n … Let" / (a fórmula) / "and … be
 * elements of K^n." O texto que vem depois é do mesmo item enquanto o anterior não fechou a frase: o parágrafo solto
 * (`CONTENT`) logo abaixo entra nele, com o recorte dele, na ordem.
 */
export function mergeDangling(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  for (const draft of drafts) {
    const previous = out.at(-1);
    if (
      previous &&
      draft.kind === "CONTENT" &&
      (previous.kind === "EXAMPLE" || previous.kind === "SUBSECTION") &&
      draft.parentKey === previous.parentKey &&
      draft.pageNumber - (previous.regions.at(-1)?.pageNumber ?? previous.pageNumber) <= 1 &&
      !SENTENCE_END.test(previous.text.trim())
    ) {
      out[out.length - 1] = {
        ...previous,
        text: `${previous.text}\n${draft.text}`,
        regions: [...previous.regions, ...draft.regions.map((region) => ({ ...region, role: "CONTINUATION" as const }))],
        lines: [...previous.lines, ...draft.lines],
        evidence: [...previous.evidence, "o parágrafo seguinte continua a frase que a fórmula em destaque partiu"],
      };
      continue;
    }
    out.push(draft);
  }
  return out;
}

const HEAD_BAND = 0.055;

/**
 * A cabeça corrente ("2  VECTOR SPACES  [I, §1]") e o número da página não são do item que vira a página: o recorte que
 * só os cobre sai, e o que começa nela passa a começar abaixo dela. Sem isto a visão recebe uma faixa só de cabeça e
 * responde com um comentário. O item que só tem esse recorte o conserva.
 */
export function trimHeadRegions(drafts: readonly DraftItem[]): DraftItem[] {
  return drafts.map((draft) => {
    if (draft.regions.length === 0 || draft.kind === "CHAPTER" || draft.kind === "SECTION") return draft;
    const kept = draft.regions
      .map((region, index) => {
        if (index === 0 && region.role === "PRIMARY") return region;
        const { y, height } = region.box;
        if (y + height <= HEAD_BAND + 0.02) return null;
        if (y >= HEAD_BAND) return region;
        const top = HEAD_BAND + 0.003;
        return { ...region, box: { ...region.box, y: top, height: Math.max(0.01, y + height - top) } };
      })
      .filter((region): region is ProposedRegion => region !== null);
    return kept.length === draft.regions.length || kept.length === 0 ? draft : { ...draft, regions: kept };
  });
}

/**
 * A visão às vezes responde com um comentário no lugar da transcrição ("The image provided contains only a running head…",
 * "I am sorry, but the image does not contain an item numbered 13") ou o junta ao fim da transcrição, quando um dos
 * recortes do item (a página seguinte) só tinha a cabeça. Vale o que vem antes do primeiro parágrafo de comentário; a
 * leitura que era só comentário é descartada (o item fica sem leitura e a revisão o vê).
 */
const META = /^(?:the (?:provided |current )?(?:image|input|crop)(?! of\b)|i cannot|i can't|i am (?:sorry|unable)|i'm (?:sorry|unable)|sorry|there is no|no (?:text|content) |according to the instructions|this image|please provide|however, if you|since (?:the (?:provided )?image|item \d)|the user provided)/i;
export function cleanReading(latex: string): string | null {
  const paragraphs = latex.split(/\n{2,}/);
  const cut = paragraphs.findIndex((paragraph) => META.test(paragraph.trim()) || /running head/i.test(paragraph));
  const text = repairDisplay((cut < 0 ? paragraphs : paragraphs.slice(0, cut)).join("\n\n")).trim();
  return text === "" ? null : text;
}

/**
 * A matemática em destaque que a visão escreve sem cuidado: o ambiente (`\begin{vmatrix}`) sem `\[`, o `\]` repetido
 * (`\[ … \]. \]`), o `\[` que fica aberto pelo parágrafo adiante, e o `\textbf{}` vazio no lugar de um asterisco.
 * O ambiente solto fora de `$` ganha `\[ … \]` (com o ponto ou a vírgula que o segue dentro), o `\]` que não tem `\[`
 * sai, o `\[` aberto fecha na linha em branco (a fórmula em destaque não atravessa parágrafo) e no fim do texto. A
 * quebra de linha `\\` é consumida antes (`\\[2pt]` não abre fórmula).
 */
const DISPLAY_ENVS = new Set(["aligned", "align", "align*", "array", "cases", "matrix", "pmatrix", "bmatrix", "vmatrix", "Vmatrix", "gathered", "split"]);

export function repairDisplay(latex: string): string {
  let out = "";
  let open = false;
  let inline = false;
  let wrapped: { env: string; depth: number } | null = null;
  let i = 0;
  while (i < latex.length) {
    const rest = latex.slice(i, i + 40);
    if (rest.startsWith("\\\\")) {
      out += "\\\\";
      i += 2;
    } else if (rest.startsWith("\\[")) {
      if (!open && !inline) {
        out += "\\[";
        open = true;
      }
      i += 2;
    } else if (rest.startsWith("\\]")) {
      if (open) out += "\\]";
      open = false;
      i += 2;
    } else if (rest.startsWith("\\begin{") || rest.startsWith("\\end{")) {
      const named = /^\\(begin|end)\{([A-Za-z*]+)\}/.exec(rest);
      if (!named) {
        out += "\\";
        i += 1;
        continue;
      }
      const env = named[2]!;
      if (named[1] === "begin") {
        if (!open && !inline && wrapped === null && DISPLAY_ENVS.has(env)) {
          out += "\\[ ";
          wrapped = { env, depth: 0 };
        }
        if (wrapped && env === wrapped.env) wrapped.depth += 1;
        out += named[0];
        i += named[0].length;
      } else {
        out += named[0];
        i += named[0].length;
        if (wrapped && env === wrapped.env && --wrapped.depth === 0) {
          if (/^[.,;]/.test(latex.slice(i, i + 1))) {
            out += latex[i];
            i += 1;
          }
          out += " \\]";
          wrapped = null;
        }
      }
    } else if (rest[0] === "\\") {
      out += rest.slice(0, 2);
      i += 2;
    } else if (rest[0] === "$") {
      if (!open) inline = !inline;
      out += "$";
      i += 1;
    } else if (rest.startsWith("\n\n") && open) {
      out += "\n\\]\n\n";
      open = false;
      i += 2;
    } else {
      out += rest[0];
      i += 1;
    }
  }
  if (open) out += "\n\\]";
  return out.replace(/\\(?:textbf|emph|textit)\{\s*\}/g, "");
}

/**
 * A visão escreve cada resposta do fim do Strang com o rótulo impresso (`3.3.12 …`). O plano de aprovação reparte por
 * `Exercises 3.3` e `12. …`: a conversão é feita aqui, no código, e não pelo modelo (que errava o rótulo). O que vem
 * antes do primeiro rótulo da página continua a resposta da página anterior. Rótulos de apêndice (`A.1`) abrem um grupo
 * que não existe no livro, para não colar o texto na resposta de cima.
 */
export function labelledAnswersToBlocks(reading: string): string {
  const out: string[] = [];
  let group: string | null = null;
  for (const line of reading.split("\n")) {
    const label = /^\s*\$?(\d{1,2})\.(\d{1,2})\.(\d{1,3})\$?\.?\s+(.*)$/.exec(line);
    if (label) {
      const next = `${label[1]}.${label[2]}`;
      if (next !== group) {
        out.push(`Exercises ${next}`);
        group = next;
      }
      out.push(`${label[3]}. ${label[4]}`);
      continue;
    }
    const appendix = /^\s*\$?([AB])\.(\d{1,3})\$?\.?\s+(.*)$/.exec(line);
    if (appendix) {
      if (group !== `0.${appendix[1]}`) out.push("Exercises 0.0");
      group = `0.${appendix[1]}`;
      out.push(`${appendix[2]}. ${appendix[3]}`);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}


/**
 * O número no começo da leitura de um exercício: a visão o escreve como está impresso ("1.3.1", "3.1", "3"), e a aprovação
 * só tira do enunciado o "n." do rótulo do item. O rótulo que termina no número esperado vira `n.`; a leitura que era só o
 * rótulo (a visão não leu o enunciado) é descartada.
 */
export function normalizeLead(latex: string, number: string): string | null {
  if (/^\s*(?:\d{1,2}\.){0,2}\d{1,3}\.?\s*$/.test(latex)) return null;
  const lead = /^\s*((?:\d{1,2}\.){0,2}(\d{1,3}))\.?(?:\s+|$)/.exec(latex);
  if (!lead || lead[2] !== number) return latex;
  const rest = latex.slice(lead[0].length).trim();
  return rest === "" ? null : `${number}. ${rest}`;
}
