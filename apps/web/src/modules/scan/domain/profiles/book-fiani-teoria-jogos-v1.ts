import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { inkFigureGraphics } from "../ink-figures";
import { stripAccents } from "../text";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { blockRect, dehyphenate, flowText, mathSignals, rekey } from "./estat-kit-morgado-ross";
import { fianiPayoffTable } from "./fiani-payoff-table";
import { paragraphStart } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-fiani-teoria-jogos-v1` — *Teoria dos Jogos* (Ronaldo Fiani, 3ª ed., Elsevier/Campus), 398 páginas, PDF **escaneado** com
 * a camada de OCR do Acrobat (Paper Capture): a camada acerta as palavras e erra a matemática ("0" sai "O", "−1" sai "- 1", a
 * fração sai em pedaços) e **não distingue os corpos de fonte** (o título de seção em negrito sai em Times ou Helvetica, ao acaso).
 *
 * O livro: nove capítulos que abrem por um algarismo gigante (44 pt) e o título em 23 pt, seções e subseções de dois níveis
 * (que o **sumário** lista, e por isso o perfil as acha pelo texto, não pelo corpo), "EXEMPLO N" e "BOX N.M" (caixas de corpo
 * menor), figuras ("Figura 2.8 …") e, no fim de cada capítulo, o bloco **"EXERCÍCIOS"** com a numeração `capítulo.número`
 * ("2.1", "2.10"). As respostas (pp. 369–389 do PDF) são outra varredura (`book-fiani-respostas-v1`).
 *
 * **A chave estável** é o endereço do livro, como no Ross: `CHAPTER:<n>`, `SECTION:<n>.<k>` (a ordem do sumário), `SUBSECTION:<n>.<k>.<j>`,
 * `GROUP:<capítulo>`, `QUESTION:<capítulo>:<número>` (a letra, `…:a`, nasce na aprovação) e `EXAMPLE:<capítulo>.<n>` /
 * `EXAMPLE:BOX<capítulo>.<n>`. O rótulo da questão é o número dentro do capítulo ("10.") porque o plano de respostas casa pelo
 * número; o impresso ("2.10") fica em `metadata.printed`.
 *
 * **Matrizes de recompensas** (a forma estratégica) viram `tabular` (`fiani-payoff-table.ts`: a grade é da camada, o "O" vira "0");
 * a **árvore de jogo** e o gráfico são sempre figura recortada do PDF (`pixelGraphics`: a tinta da página).
 */

interface TocEntry {
  readonly level: 1 | 2;
  readonly title: string;
}

/** O sumário do livro (pp. v–xii): o que a camada de OCR não diz pelo corpo de fonte, o título diz. */
export const FIANI_TOC: Readonly<Record<string, readonly TocEntry[]>> = {
  "1": [
    { level: 1, title: "O Interesse por Jogos" },
    { level: 1, title: "Entendendo a Lógica da Situação: a Batalha do Mar de Bismarck" },
    { level: 1, title: "As Vantagens de Estudar Teoria dos Jogos" },
    { level: 1, title: "Quando Estamos Jogando" },
    { level: 1, title: "Algumas Situações que Podem ser Estudadas como Jogos" },
    { level: 1, title: "A Teoria da Escolha Racional" },
    { level: 1, title: "Jogando com as Preferências: O Paradoxo de Condorcet" },
    { level: 1, title: "Afinal, a Vida é um Jogo?" },
    { level: 1, title: "Uma Muito Breve História da Teoria dos Jogos" },
  ],
  "2": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "Representando as Ações dos Jogadores e suas Consequências" },
    { level: 2, title: "Empregando a Forma Estratégica ou Normal para Representar um Jogo Simultâneo" },
    { level: 2, title: "Empregando a Forma Estendida para Representar um Jogo Sequencial" },
    { level: 2, title: "Estratégias e Conjuntos de Informação" },
    { level: 2, title: "Forma Estratégica versus Forma Estendida" },
  ],
  "3": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "Uma Primeira Busca da Solução do Jogo: Eliminando Estratégias Estritamente Dominadas" },
    { level: 2, title: "Eliminação Iterativa de Estratégias Estritamente Dominadas" },
    { level: 2, title: "Estratégias Racionalizáveis e Melhor Resposta" },
    { level: 2, title: "A Limitação do Método de Eliminação Iterativa de Estratégias Estritamente Dominadas" },
    { level: 1, title: "Solucionando um Jogo Simultâneo: o Equilíbrio de Nash" },
    { level: 2, title: "Equilíbrio de Nash Estrito" },
    { level: 2, title: "Equilíbrio em Estratégias Estritamente Dominantes e Equilíbrio de Nash Estrito" },
    { level: 2, title: "Equilíbrio de Nash e Ótimo de Pareto" },
    { level: 2, title: "Um Caso de Mais do que um Equilíbrio de Nash" },
    { level: 2, title: "Selecionando entre Vários Equilíbrios de Nash na Prática: o Conceito de Ponto Focal" },
    { level: 2, title: "Um Caso em que Não Há Equilíbrio de Nash" },
    { level: 1, title: "Alguns Jogos Importantes" },
  ],
  "4": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "O Modelo de Cournot (ou de Determinação Simultânea de Quantidades)" },
    { level: 2, title: "O Modelo de Cournot com Duas Empresas" },
    { level: 2, title: "O Modelo de Cournot e a Eficiência de Pareto: o Cartel" },
    { level: 2, title: "O Modelo de Cournot com Mais de Duas Empresas" },
    { level: 1, title: "O Modelo de Bertrand (ou de Determinação Simultânea de Preços)" },
    { level: 2, title: "O Modelo de Bertrand sem Restrição de Capacidade" },
    { level: 2, title: "O Modelo de Bertrand com Restrição de Capacidade: o Paradoxo de Edgeworth" },
    { level: 2, title: "O Modelo de Bertrand com Diferenciação de Produtos" },
    { level: 1, title: "O Jogo da Localização" },
    { level: 2, title: "O Jogo da Localização sem Custos de Transporte" },
    { level: 2, title: "O Jogo da Localização com Custos de Transporte" },
    { level: 1, title: "O Problema dos Recursos Comuns" },
  ],
  "5": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "De Volta à Batalha do Mar de Bismarck" },
    { level: 1, title: "Os Jogos Estritamente Competitivos ou Jogos de Soma Zero" },
    { level: 1, title: "Analisando o Equilíbrio em Jogos Estritamente Competitivos: Minimax e Maximin" },
    { level: 2, title: "O Jogo do Apadrinhamento" },
    { level: 1, title: "Estratégias Mistas em Jogos Estritamente Competitivos" },
    { level: 2, title: "Uma Aplicação de Estratégias Mistas a Jogos Não Estritamente Competitivos" },
  ],
  "6": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "Os Limites do Equilíbrio de Nash em um Jogo Sequencial: o Jogo da Entrada" },
    { level: 1, title: "O Equilíbrio de Nash Perfeito em Subjogos" },
    { level: 1, title: "O Método da Indução Reversa" },
    { level: 1, title: "Quando Acreditar (ou Não) em Ameaças e Promessas" },
    { level: 1, title: "Tornando Ameaças e Promessas Críveis: Movimentos Estratégicos" },
    { level: 1, title: "Jogos Sequenciais de Estratégias Contínuas" },
    { level: 2, title: "O Modelo de Liderança de Quantidades (Stackelberg)" },
    { level: 2, title: "O Modelo de Liderança de Preços: um Caso de Conluio Tácito" },
  ],
  "7": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "Aplicando Jogos Repetidos a Cartéis" },
    { level: 1, title: "O Problema da Cooperação em Jogos Repetidos Finitos" },
    { level: 2, title: "Equilíbrio Perfeito em Subjogos em Jogos Repetidos Finitos" },
    { level: 1, title: "Jogos Infinitamente Repetidos: Tentando Promover a Cooperação" },
    { level: 1, title: "Há Muitas Possibilidades de Cooperação" },
    { level: 1, title: "De Volta ao Problema da Estabilidade dos Cartéis" },
  ],
  "8": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "O Equilíbrio de Nash Bayesiano" },
    { level: 1, title: "O Modelo de Cournot com Informação Incompleta" },
    { level: 1, title: "Desenho de Mecanismo" },
    { level: 1, title: "O Princípio da Revelação" },
    { level: 1, title: "Uma Aplicação de Jogos de Informação Incompleta: Leilões" },
    { level: 2, title: "Elementos Básicos de Leilões" },
    { level: 2, title: "O Leilão Simultâneo de Envelopes Lacrados" },
    { level: 2, title: "O Leilão de Vickrey ou de Segundo Preço" },
    { level: 2, title: "Leilão Holandês, Leilão Inglês e Equivalência Estratégica entre Leilões" },
    { level: 2, title: "Leilões de Valor Comum e a Maldição do Vencedor" },
  ],
  "9": [
    { level: 1, title: "Introdução" },
    { level: 1, title: "Equilíbrio Bayesiano Perfeito" },
    { level: 2, title: "O Teorema de Bayes" },
    { level: 2, title: "O Equilíbrio Perfeito Bayesiano em Jogos Sequenciais de Informação Incompleta" },
    { level: 1, title: "Jogos de Sinalização" },
  ],
};

/** Os títulos dos capítulos (o sumário): a camada parte o título em 2 ou 3 linhas de 23 pt, e às vezes erra o acento. */
export const FIANI_CHAPTER_TITLES: Readonly<Record<string, string>> = {
  "1": "Por Que Estudar Teoria dos Jogos?",
  "2": "Modelos de Jogos: Representando uma Situação de Interação Estratégica",
  "3": "Jogos Simultâneos: Encontrando as Melhores Respostas Estratégicas",
  "4": "Aplicando o Equilíbrio de Nash: Interagindo Estrategicamente",
  "5": "Jogos Estritamente Competitivos e Estratégias Mistas: Prevenindo-se no Conflito",
  "6": "Jogos Sequenciais: Avaliando Ameaças e Promessas",
  "7": "Jogos Repetidos: Induzindo a Cooperação",
  "8": "Jogos Simultâneos de Informação Incompleta: Desenho de Leilões",
  "9": "Outros Jogos de Informação Assimétrica: Equilíbrio Perfeito Bayesiano e Sinalização",
};

/**
 * A figura do livro escaneado pela tinta da página (`ink-figures.ts`), com duas medidas do Fiani: a figura pode abrir logo sob o
 * cabeçalho corrente (a árvore da p. 65 começa a 50 pt do alto, e o padrão corta os 9% de cima), e o ícone de caixa de destaque
 * (a lâmpada e a pessoa ao lado da definição, estreito e colado à margem) não é figura.
 */
export function fianiInkFigures(pixels: Parameters<typeof inkFigureGraphics>[0], page: { readonly width: number; readonly height: number }): ReturnType<typeof inkFigureGraphics> {
  return inkFigureGraphics(pixels, page, { header: 0.03 }).filter((box) => !(box.x1 - box.x0 < 60 && box.x1 < 0.22 * page.width) && !(box.y1 < 0.09 * page.height));
}

/** Só as letras e os algarismos, sem acento e em minúscula: a camada parte palavras ("Apadrinham ento") e erra a pontuação. */
const letters = (text: string): string => stripAccents(text).normalize("NFC").toLowerCase().replace(/[^a-z0-9]/g, "");

/** A distância de edição, com teto: o OCR erra uma ou duas letras de um título, não dez. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const value = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(value);
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length]!;
}

const tolerance = (length: number): number => Math.max(1, Math.round(length * 0.08));

/** O título do sumário (e a sua posição) que as `lines` linhas juntas formam. */
function matchToc(chapter: string, joined: string): { index: number; entry: TocEntry } | null {
  const entries = FIANI_TOC[chapter] ?? [];
  const target = letters(joined);
  if (target.length < 5) return null;
  // O título mais próximo vence: "com Custos de Transporte" e "sem Custos de Transporte" ficam a duas letras um do outro.
  let found: { index: number; entry: TocEntry; distance: number } | null = null;
  entries.forEach((entry, index) => {
    const wanted = letters(entry.title);
    const limit = tolerance(wanted.length);
    const distance = editDistance(target, wanted, limit);
    if (distance <= limit && (found === null || distance < found.distance)) found = { index, entry, distance };
  });
  const best = found as { index: number; entry: TocEntry } | null;
  return best === null ? null : { index: best.index, entry: best.entry };
}

const EXERCISES = "exercicios";
const EXAMPLE = /^EXEMPLO\s+(\d{1,2})$/;
const BOX = /^BOX\s+(\d)\s?[.,]?\s?(\d{1,2})$/i;
/**
 * O número do exercício ou da resposta, com os erros do OCR: "2.1 O" é 2.10 (o zero vira "O" e se separa do um), "5.l" é o número
 * que o OCR não leu (o `l` no lugar do algarismo), "5.1 o" é 5.10. Capítulo, ponto, número e o resto da linha.
 */
const NUMBER_PART = String.raw`(\d\s?[OoIl]|\d{1,2}|[lI!|])(?=[\s)}\].:~;-]|$)`;
const EXERCISE_NUMBER = new RegExp(String.raw`^(\d{1,2})\s?\.\s?${NUMBER_PART}\s*[^\p{L}\d]{0,3}\s*(.*)$`, "u");
const ANSWER_NUMBER = new RegExp(String.raw`^[^\p{L}\d]{0,2}(\d{1,2})\s?\.\s?${NUMBER_PART}\s?[)}\]]\s*(.*)$`, "u");

/** Os números que o texto "raw" pode ser, na ordem da preferência, dado o último visto: o que segue o anterior vale primeiro. */
function candidates(raw: string, previous: number): number[] {
  const compact = raw.replace(/\s/g, "");
  if (/^[lI!|]$/.test(compact)) return [previous + 1];
  if (/^\d[OoIl]$/.test(compact)) return [Number.parseInt(`${compact[0]}0`, 10), Number.parseInt(compact[0]!, 10)];
  return [Number.parseInt(compact, 10)];
}

/** Segue o anterior; pular até dois é o OCR que não leu um número. */
const follows = (number: number, previous: number): boolean => Number.isFinite(number) && number >= 1 && number <= 30 && (number === previous + 1 || (number > previous + 1 && number <= previous + 3));

export function exerciseNumberOf(text: string, chapter: string, previous: number): { number: number; rest: string } | null {
  const found = EXERCISE_NUMBER.exec(text.trim().normalize("NFC"));
  if (!found || found[1] !== chapter) return null;
  const number = candidates(found[2]!, previous).find((candidate) => follows(candidate, previous));
  return number === undefined ? null : { number, rest: found[3] ?? "" };
}

const isChapterDigit = (line: { readonly size: number; readonly text: string }): boolean => line.size >= 40 && /^[1-9]$/.test(line.text.trim());

const chapterOf = (context: WalkContext): string | null => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? null;
/**
 * O critério de visão do Fiani. O `mathSignals` do kit dos livros de probabilidade acusa "variável" em toda letra solta e "relação" em
 * toda chave, e este livro é de jogos: o nó "E" ou "F", a estratégia `{Investe}` e o jogador "A" são prosa (42% dos parágrafos iriam à
 * visão). Aqui só contam a conta (`=`, `<`, `>`, expoente, operação entre números), o símbolo, o índice colado ("q1", "p2"), a função
 * com igualdade ("CT(q) = …") e a lacuna que a camada deixou onde havia fração.
 */
export function fianiSignals(text: string): readonly string[] {
  const base = text.replace(/[{}[\]]/g, " ");
  const reasons = mathSignals(base).filter((reason) => reason !== "variável" && reason !== "função");
  if (/(?<![\p{L}])\p{L}{1,3}\s?\(\s*[\p{L}\d_]{1,4}\s*\)\s*[=<>]/u.test(base)) reasons.push("função");
  return reasons;
}

/** A leitura mais comum que o OCR erra em português: "uma" sai "urna" (o "m" vira "rn"). */
const fixOcr = (text: string): string => text.replace(/\burna (?!de\b|eleitoral|eletr[ôo]nica|fechada)/g, "uma ").replace(/\bUrna (?!de\b|eleitoral)/g, "Uma ");

/** As letras "a.", "b.", "c." de um exercício viram "a)", "b)", "c)" (o divisor de subquestões, ADR 0012, conhece o parêntese); o OCR lê "c." como "e.". */
export function lettersToParen(text: string): string {
  const lines = text.split("\n");
  let expected = "a".charCodeAt(0);
  const out = lines.map((line) => {
    const found = /^(\s*)([a-h])\s?[.)]\s+(?=\S)/.exec(line);
    if (!found) return line;
    const letter = found[2]!;
    const wanted = String.fromCharCode(expected);
    const ocr = wanted === "c" && letter === "e";
    if (letter !== wanted && !ocr) return line;
    expected++;
    return `${found[1]}${wanted}) ${line.slice(found[0].length)}`;
  });
  return expected - "a".charCodeAt(0) >= 2 ? out.join("\n") : text;
}

const TEXTUAL = new Set(["EXERCISE", "ITEM", "CONTENT", "EXAMPLE", "SUBSECTION", "QUESTION", "NOTE"]);

/** O item pelo critério: texto da camada (sem a quebra de linha) quando é prosa; a visão, com o prompt, quando tem conta. */
function withFianiVision(draft: DraftItem, prompt: string | null, hasTable = false): DraftItem {
  if (!TEXTUAL.has(draft.kind)) return draft;
  const text = fixOcr(dehyphenate(draft.kind === "EXERCISE" ? lettersToParen(draft.text) : draft.text));
  const reasons = [...fianiSignals(flowText(text)), ...(hasTable ? ["tabela (matriz de recompensas)"] : [])];
  const needsMath = reasons.length > 0;
  const prose = draft.kind === "EXERCISE" ? text.replace(/\n(?=[a-h]\) )/g, "\n\n") : text;
  return {
    ...draft,
    text,
    needsMath,
    latex: needsMath ? null : escapeLatexText(draft.kind === "EXERCISE" ? prose.split(/\n\n/).map(flowText).join("\n\n") : flowText(text)),
    evidence: needsMath ? [...draft.evidence, `visão: a camada de OCR tem sinal de matemática (${reasons.join(", ")})`] : draft.evidence,
    metadata: { ...draft.metadata, ...(needsMath && prompt ? { visionPrompt: prompt } : {}), ...(needsMath ? { visionReasons: [...reasons] } : {}) },
  };
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "NOTE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.trim().normalize("NFC");

  if (isChapterDigit(line)) {
    const previous = context.lastSibling("CHAPTER");
    const number = text;
    const sequence = (previous?.number ? Number.parseInt(previous.number, 10) : 0) + 1;
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title: FIANI_CHAPTER_TITLES[number] ?? null,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.95, continuity: Number.parseInt(number, 10) === sequence ? 0.95 : 0.6 },
      evidence: ["algarismo do capítulo em corpo gigante (44 pt)", "o título é o do sumário"],
    };
  }

  const chapter = chapterOf(context);
  if (chapter === null) return null;
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  // O rodapé: nota em corpo pequeno que abre por número ("4 Também denominados jogos estáticos."), no pé da página.
  if (!inGroup && line.size <= 8.6 && line.y0 > 0.78 * (context.doc.pages.find((page) => page.pageNumber === line.pageNumber)?.height ?? 650) && /^\d{1,2}\s+\p{Lu}/u.test(text) && !context.open.some((element) => element.kind === "EXAMPLE")) {
    return {
      kind: "NOTE",
      label: null,
      number: null,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.8, layout: 0.85 },
      evidence: ["nota de rodapé: corpo pequeno no pé da página"],
    };
  }
  // O texto que volta na página seguinte fecha a nota de rodapé.
  const top = context.open.at(-1);
  if (top?.kind === "NOTE" && line.pageNumber !== top.anchor.pageNumber) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.75, layout: 0.8 }, evidence: ["o texto volta depois da nota de rodapé"], closes: ["NOTE"] };
  }

  if (letters(text) === EXERCISES && line.size >= 9) {
    return {
      kind: "EXERCISE_GROUP",
      label: chapter,
      number: chapter,
      title: "Exercícios",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.85 },
      evidence: ['título "EXERCÍCIOS" no fim do capítulo'],
      closes: ["SECTION", "SUBSECTION", "EXAMPLE", "NOTE"],
    };
  }

  if (inGroup) {
    const previous = context.lastSibling("EXERCISE");
    const found = exerciseNumberOf(text, chapter, Number.parseInt(previous?.number ?? "0", 10));
    if (found) {
      return {
        kind: "EXERCISE",
        label: `${found.number}.`,
        number: String(found.number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: found.number === Number.parseInt(previous?.number ?? "0", 10) + 1 ? 0.95 : 0.7, typography: 0.8 },
        evidence: [`número ${chapter}.${found.number} do capítulo, no começo da linha`, previous ? `segue o ${previous.number}` : "primeiro do bloco"],
        metadata: { printed: `${chapter}.${found.number}` },
        closes: ["EXERCISE"],
      };
    }
    return null;
  }

  const example = EXAMPLE.exec(text) ?? null;
  const box = BOX.exec(text) ?? null;
  if ((example || box) && line.size <= 12) {
    const title = context.peek(1);
    const hasTitle = title && title.pageNumber === line.pageNumber && title.y0 - line.y1 < 14 && title.text.trim().length >= 4 && title.size <= 12;
    const number = example ? `${chapter}.${example[1]}` : `BOX${box![1]}.${box![2]}`;
    return {
      kind: "EXAMPLE",
      label: example ? `Exemplo ${example[1]}` : `Box ${box![1]}.${box![2]}`,
      number,
      title: hasTitle ? title.text.trim() : null,
      extent: "until-boundary",
      lines: hasTitle ? 2 : 1,
      confidence: { pattern: 0.95, layout: 0.85 },
      evidence: [example ? `"EXEMPLO ${example[1]}" na caixa do exemplo` : `"BOX ${box![1]}.${box![2]}" na caixa de destaque`],
    };
  }

  // Título de seção ou de subseção: o sumário diz quais são, e o texto casa (o corpo da fonte não distingue).
  if (text.length >= 5 && text.length <= 95 && !/[.;,]$/.test(text.replace(/\?$/, ""))) {
    const parts = [text];
    let consumed = 1;
    for (let attempt = 0; attempt < 3; attempt++) {
      const joined = parts.join(" ");
      const hit = /^Figura\b/i.test(joined) || /^Figura\b/i.test(context.doc.lines[line.order - 1]?.text ?? "") ? null : matchToc(chapter, joined);
      // Os títulos do sumário vêm em ordem: o que não passa do último já aberto é uma citação (a legenda de figura repete o título).
      const lastToc = Math.max(Number(context.lastSibling("SECTION")?.metadata["toc"] ?? 0), Number(context.lastSibling("SUBSECTION")?.metadata["toc"] ?? 0));
      if (hit && hit.index + 1 > lastToc) {
        const level = hit.entry.level;
        const sectionNumber = (hit.index + 1).toString();
        const code = `${chapter}.${hit.index + 1}`;
        return {
          kind: level === 1 ? "SECTION" : "SUBSECTION",
          label: null,
          number: code,
          title: hit.entry.title,
          extent: "heading",
          lines: consumed,
          confidence: { pattern: 0.92, typography: 0.8 },
          evidence: [`título do sumário (${level === 1 ? "seção" : "subseção"} ${sectionNumber} do capítulo ${chapter})`],
          metadata: { toc: hit.index + 1 },
        };
      }
      const next = context.peek(consumed);
      if (!next || next.pageNumber !== line.pageNumber || next.y0 - context.peek(consumed - 1)!.y1 > 12 || next.text.trim().length > 70) break;
      parts.push(next.text.trim());
      consumed++;
    }
  }

  return paragraphStart(context, ["CHAPTER", "SECTION", "SUBSECTION"]);
}

/** As zonas: a abertura (capa, sumário, introdução), o texto, e, do título "Respostas de Exercícios", as respostas, a bibliografia e o índice. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const start = sorted[0]?.pageNumber ?? 1;
  const first = sorted.find((page) => page.lines.some(isChapterDigit));
  const answers = sorted.find((page) => page.lines.some((line) => line.size >= 20 && letters(line.text) === "respostasdeexercicios"));
  const zones: DocumentZone[] = [];
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, introdução)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (answers) zones.push({ label: "Respostas, bibliografia e índice", from: answers.pageNumber, skip: true });
  return zones;
}

/**
 * As linhas que estão dentro de uma moldura de tabela desenhada (a matriz de recompensas: um retângulo com fios, quatro ou mais células de
 * texto). O texto dessas células sai da camada em pedaços e fora de ordem ("O, 10"), e o item que as contém vai à visão, que lê a imagem
 * e escreve o `tabular`.
 */
function linesInTables(pages: readonly PageModel[]): Set<string> {
  const ids = new Set<string>();
  for (const page of pages) {
    for (const frame of page.graphics) {
      const width = frame.x1 - frame.x0;
      const height = frame.y1 - frame.y0;
      if (frame.kind !== "drawing" || width < 50 || height < 16 || width > page.width * 0.99) continue;
      const inside = page.lines.filter((line) => (line.x0 + line.x1) / 2 >= frame.x0 - 2 && (line.x0 + line.x1) / 2 <= frame.x1 + 2 && (line.y0 + line.y1) / 2 >= frame.y0 - 2 && (line.y0 + line.y1) / 2 <= frame.y1 + 2);
      if (inside.length >= 4) for (const line of inside) ids.add(line.id);
    }
  }
  return ids;
}

/** A página de abertura do capítulo tem o algarismo, o título e a epígrafe: nada disso é texto do livro. */
function withoutOpener(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page) => {
    const digit = page.lines.find(isChapterDigit);
    if (!digit) return page;
    const chapter = digit.text.trim();
    // A primeira linha que casa com um título do sumário (ou "INTRODUÇÃO") abre o texto; o que vem antes é a abertura.
    const body = page.lines.filter((line) => line.y0 > digit.y1);
    const firstHeading = body.find((line) => (line.text.trim().length >= 5 && matchToc(chapter, line.text) !== null) || letters(line.text) === "introducao");
    const cut = firstHeading ? firstHeading.y0 - 2 : digit.y1 + (page.height - digit.y1) * 0.3;
    return { ...page, lines: page.lines.filter((line) => line === digit || line.y0 >= cut) };
  });
}

export const bookFianiTeoriaJogosV1: CaptureProfile = {
  id: "book-fiani-teoria-jogos-v1",
  version: 1,
  label: "Fiani — Teoria dos Jogos",
  documentKind: "BOOK",
  description:
    'Teoria dos Jogos (Fiani, 3ª ed.), escaneado com camada de OCR: capítulos pelo algarismo gigante, seções e subseções pelo sumário, "EXEMPLO N" e "BOX N.M", figuras recortadas (árvores e gráficos), matrizes de recompensas em tabular e o bloco "EXERCÍCIOS" de cada capítulo. O texto vem da camada; a visão lê só o item com sinal de matemática. As respostas têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },
  pixelGraphics: { dpi: 100, analyze: fianiInkFigures },

  zones: zonesOf,
  prepare: withoutOpener,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let exemplos = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (isChapterDigit(line)) aberturas++;
        else if (EXAMPLE.test(line.text.trim()) || BOX.test(line.text.trim())) exemplos++;
        else if (letters(line.text) === EXERCISES && line.size >= 9) blocos++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 6 + exemplos * 2 + blocos * 4) / (paginas * 1.5)),
      evidence: `${aberturas} aberturas de capítulo, ${exemplos} exemplos/boxes e ${blocos} blocos "EXERCÍCIOS" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  isProtected(line) {
    const text = line.text.trim();
    return isChapterDigit(line) || EXAMPLE.test(text) || BOX.test(text) || (letters(text) === EXERCISES && line.size >= 9);
  },

  /** A chave estável, a letra do item, a matriz de recompensas em tabular e o critério de visão. */
  refineDrafts(drafts, context) {
    const inTable = linesInTables(context.pages);
    const keyed = rekey(drafts, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "SUBSECTION") {
        // A subseção é endereçada pela posição no sumário do capítulo (o mesmo número do SECTION não serve: são listas diferentes).
        return draft.number === null ? null : `SUBSECTION:${draft.number}`;
      }
      if (draft.kind === "EXAMPLE") return draft.number === null ? null : `EXAMPLE:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") {
        if (parent?.number == null || draft.number === null) return null;
        return `QUESTION:${parent.number}:${draft.number}`;
      }
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    return keyed.map((draft) => {
      if (draft.kind === "FIGURE") return fianiPayoffTable(draft);
      const prompt = draft.kind === "EXERCISE" ? "fiani-item" : "fiani-teoria";
      const withCriterion = withFianiVision(draft, prompt, draft.lines.some((line) => inTable.has(line.id)));
      return draft.kind === "EXERCISE_GROUP" && draft.number !== null ? { ...withCriterion, metadata: { ...withCriterion.metadata, exercise: draft.number } } : withCriterion;
    });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Teoria dos Jogos (Fiani): capítulo, seção e subseção do sumário, exemplo, box, nota de rodapé, bloco de exercícios (EXERCISE_GROUP) e exercício numerado capítulo.número com partes a), b)."),
};

// ─── As respostas do fim do livro ───────────────────────────────────────────

const ANSWER_PAGE_FROM = 369;

function answerStart(text: string, previous: { chapter: number; number: number } | null): { chapter: number; number: number } | null {
  const found = ANSWER_NUMBER.exec(text.trim().normalize("NFC"));
  if (!found) return null;
  const chapter = Number.parseInt(found[1]!, 10);
  if (chapter < 1 || chapter > 9) return null;
  const before = previous !== null && previous.chapter === chapter ? previous.number : 0;
  const number = candidates(found[2]!, before).find((candidate) => follows(candidate, before));
  if (number === undefined) return null;
  if (previous === null) return chapter === 1 && number === 1 ? { chapter, number } : null;
  if (previous.chapter === chapter) return { chapter, number };
  return chapter === previous.chapter + 1 && number <= 2 ? { chapter, number } : null;
}

/** Cada resposta é um item (ANSWER) do "N.M)" ao seguinte; a visão lê o recorte dele, e a aprovação grava na Resposta do exercício. */
function buildAnswers(pages: readonly PageModel[]): DraftItem[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  interface Open {
    chapter: number;
    number: number;
    pageNumber: number;
    lines: { pageNumber: number; text: string; x0: number; y0: number; x1: number; y1: number }[];
  }
  const answers: Open[] = [];
  let current: Open | null = null;
  let previous: { chapter: number; number: number } | null = null;
  for (const page of sorted) {
    // O cabeçalho corrente ("Respostas de Exercícios 367", "362 TEORIA DOS JOGOS ELSEVIER") sai pelo texto, e não pela altura: a resposta
    // que abre a página (3.8, 5.10) fica logo abaixo dele, mais alta que os 8,5% que o kit corta.
    const lines = page.lines
      .filter((line) => line.y1 <= page.height * 0.985 && line.text.trim() !== "" && !(line.y0 < 60 && /TEORIA DOS JOGOS|^ELSEVIER$|Respostas de Exerc[íi]cios\s+\d+|^\d+\s+TEORIA/i.test(line.text.trim())))
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    for (const line of lines) {
      const text = line.text.trim();
      if (letters(text) === "respostasdeexercicios" || /^CAP[ÍI]TULO\s*\d{1,2}$/i.test(text)) continue;
      const start = answerStart(text, previous);
      if (start) {
        current = { ...start, pageNumber: page.pageNumber, lines: [] };
        answers.push(current);
        previous = start;
      }
      current?.lines.push({ pageNumber: page.pageNumber, text, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
    }
  }
  return answers.map((answer): DraftItem => {
    // A árvore e o gráfico da resposta não cabem na Resposta (texto): a visão lê o texto e a matriz, e o item fica marcado para a figura.
    const figures = [...new Set(answer.lines.map((line) => line.pageNumber))].reduce((sum, pageNumber) => {
      const page = sorted.find((candidate) => candidate.pageNumber === pageNumber)!;
      const mine = answer.lines.filter((line) => line.pageNumber === pageNumber);
      const top = Math.min(...mine.map((line) => line.y0));
      const bottom = Math.max(...mine.map((line) => line.y1));
      return sum + page.graphics.filter((graphic) => {
        const middle = (graphic.y0 + graphic.y1) / 2;
        const tableCells = page.lines.filter((line) => (line.x0 + line.x1) / 2 >= graphic.x0 && (line.x0 + line.x1) / 2 <= graphic.x1 && (line.y0 + line.y1) / 2 >= graphic.y0 && (line.y0 + line.y1) / 2 <= graphic.y1).length;
        return graphic.kind === "drawing" && middle >= top && middle <= bottom && graphic.y1 - graphic.y0 >= 16 && tableCells < 4;
      }).length;
    }, 0);
    const pagesOf = [...new Set(answer.lines.map((line) => line.pageNumber))];
    const regions = pagesOf.map((pageNumber, index) => {
      const page = sorted.find((candidate) => candidate.pageNumber === pageNumber)!;
      const mine = answer.lines.filter((line) => line.pageNumber === pageNumber);
      return {
        pageNumber,
        box: toNormalizedBox(blockRect(mine.map((line) => ({ ...line, spans: [], id: "", size: 0, fontName: "", bold: false, italic: false, mathRatio: 0 })) as never), page),
        role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const),
      };
    });
    return {
      key: `ANSWER:${answer.chapter}.${answer.number}`,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: `${answer.chapter}.${answer.number})`,
      number: String(answer.number),
      title: null,
      pageNumber: answer.pageNumber,
      printedPage: null,
      regions,
      text: answer.lines.map((line) => line.text).join("\n"),
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.85, layout: 0.7 },
      evidence: [`resposta do exercício ${answer.chapter}.${answer.number}: a visão lê o recorte (a ordem das linhas da camada é embaralhada onde há figura)`],
      metadata: { answerGroup: String(answer.chapter), answersTo: "QUESTION", visionPrompt: "fiani-resposta", printed: `${answer.chapter}.${answer.number}`, captureNeedsVision: 1, ...(figures > 0 ? { hasFigure: 1 } : {}) },
      lines: [],
    };
  });
}

export const bookFianiRespostasV1: CaptureProfile = {
  id: "book-fiani-respostas-v1",
  version: 1,
  label: "Fiani — Respostas de Exercícios",
  documentKind: "BOOK",
  description:
    'As "Respostas de Exercícios" (pp. 363–383 do livro, 369–389 do PDF) de Teoria dos Jogos: cada resposta "N.M)" é um item, lido pela visão no recorte dele, e a aprovação grava na Resposta do exercício do mesmo livro. Rode sobre as páginas 369 a 389.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  pixelGraphics: { dpi: 100, analyze: fianiInkFigures },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const respostas = sample.reduce((sum, page) => sum + page.lines.filter((line) => ANSWER_NUMBER.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, respostas / paginas / 4), evidence: `${respostas} respostas "N.M)" em ${paginas} páginas (a partir da ${ANSWER_PAGE_FROM})` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems: buildAnswers,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de "Teoria dos Jogos": cada item (ANSWER) é a resposta de um exercício "capítulo.número)".'),
};
