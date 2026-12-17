import type { AnchorRole } from "@modules/assets/domain/node-anchors";
import { repartitionByLetters } from "@modules/questions/domain/subquestion-split";

import { answerLatex, figureLatex } from "./approval-latex";
import { latexProblem } from "./latex-guard";
import type { ProposedRegion } from "./proposal";
import type { ResolvedBook } from "./resolution-approval-plan";
import type { ScanItem } from "./scan-item";

/**
 * O plano da aprovação das respostas do fim do livro (ADR 0017): o que cada resposta impressa em
 * "Respuestas a los ejercicios" grava na Resposta da questão **já aprovada** do mesmo livro, calculado
 * sem tocar em nada.
 *
 * Como a aprovação do livro de resoluções (ADR 0013), esta não cria nós: ela escreve numa questão que
 * existe. A diferença é o destino — a Resposta, e não a Resolução — e a fonte: o livro é o mesmo.
 *
 * A chave é "Ejercicio N, item k" (`metadata.answerGroup` e o número do item). O que não casa não se
 * perde: vai para a revisão da captura, com o motivo, e a questão que não casa fica como está.
 */

export interface AnswerApprovalInput {
  readonly items: readonly ScanItem[];
  /** Aprovação em lote: os `AUTO_ACCEPTABLE` entram junto com os aceitos. */
  readonly includeSuggested: boolean;
  /** O livro cujas questões recebem a resposta (o mesmo da varredura); `null` quando não há. */
  readonly book: ResolvedBook | null;
}

/** Uma Resposta a escrever: a da questão, ou a da subquestão pela letra. */
export interface AnswerPart {
  readonly nodeId: string;
  readonly questionId: string;
  /** "12-3" para a questão, "12-3 a)" para a subquestão. */
  readonly label: string;
  /** O texto a escrever, na Resposta ou, quando `field` é "solution", na Resolução. */
  readonly answerLatex: string;
  /**
   * Onde o texto entra: a "Resposta" (padrão) ou a "Resolução" (`metadata.answerField = "solution"`). O fim do livro das Questões ANPEC traz a
   * resolução comentada de cada item, e pelo ADR 0025 a Resposta da prova só vem do gabarito oficial: o texto do livro é Resolução.
   */
  readonly field: "answer" | "solution";
}

export interface AnswerStep {
  /** O item da resposta: é o que a aprovação marca. */
  readonly itemIds: readonly string[];
  readonly itemKey: string;
  /** Como a resposta aparece para a pessoa: "12-3" (o item 3 do exercício 12). */
  readonly shown: string;
  /** O nó da questão de primeiro nível: a marca que o item guarda. */
  readonly nodeId: string;
  readonly parts: readonly AnswerPart[];
  readonly anchors: readonly ProposedRegion[];
  readonly sourceText: string;
  /** A questão de primeiro nível, que passa a ser dona dos recortes das figuras do comentário (`figureAssetIds`). */
  readonly ownerQuestionId: string;
  /** Os recortes das figuras que o comentário traz (o gráfico entre as linhas): entram no texto como `figure` e o arquivo passa à questão. */
  readonly figureAssetIds: readonly string[];
  /** Observações que não impedem a escrita (a questão se dividiu, a resposta ficou inteira no pai). */
  readonly notes: readonly string[];
}

export interface AnswerApprovalPlan {
  readonly steps: readonly AnswerStep[];
  /** O que não foi escrito, e por quê — aparece na revisão da captura e no resumo. */
  readonly skipped: readonly { readonly itemId: string; readonly reason: string }[];
}

/** Quem é uma resposta de fim de livro: a que leva a chave "Ejercicio N" (`metadata.answerGroup`). */
export const isBookAnswer = (item: Pick<ScanItem, "kind" | "metadata">): boolean =>
  item.kind === "ANSWER" && typeof item.metadata["answerGroup"] === "string";

const integerOf = (value: string | null | undefined): string | null => {
  const digits = value === null || value === undefined ? undefined : /\d+/.exec(value)?.[0];
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};

/**
 * A chave do bloco de exercícios: o "17" do "Ejercicio 17" do Baldor, e o código do *Cálculo* de Stewart — "1.2" (seção
 * 1.2), "1.VF" (Revisão do capítulo 1, Testes Verdadeiro-Falso), "1.RE", "1.VC", "1.PS", "1.PQ". Vale para o rótulo do
 * grupo ("Exercícios 1.2", "Revisão 1: Testes Verdadeiro-Falso") e para o `answerGroup` já no código. Quando o livro numera
 * os conjuntos por seção, o rótulo inteiro é a chave ("1.1", "P.2", "3.R": *Cálculo* de Larson e Edwards).
 */
export function groupKeyOf(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  // "1.2VF" (verdadeiro/falso da seção 1.2), "1.2T" (tecnologia), "1.2P" (problemas práticos) e "1.S" (suplementares): álgebra linear.
  // "2005.7D" (as questões discursivas do capítulo 7 do livro de Economia Brasileira, que numeram de novo a partir de 1): o "D" as separa das objetivas.
  if (/^\d+\.(?:\d+(?:VF|T|P|D)?|VC|VF|RE|PS|PQ|S)$/.test(text)) return text;
  const dotted = /^([A-Za-z0-9]{1,3}\.[A-Za-z0-9]{1,3})$/.exec(text)?.[1];
  if (dotted !== undefined) return dotted.toUpperCase();
  const chapter = /(\d+)/.exec(text)?.[1];
  // Física (Halliday): "Checkpoints 2", "Questions 2" e "Problems 2" são três listas do mesmo capítulo, cada uma com a numeração dela.
  if (chapter !== undefined && /^(?:checkpoints?|questions?|problems?)\s+\d+$/i.test(text)) {
    const list = /^checkpoint/i.test(text) ? "CP" : /^question/i.test(text) ? "Q" : "P";
    return `${Number.parseInt(chapter, 10)}.${list}`;
  }
  if (chapter !== undefined && /verdadeiro/i.test(text)) return `${Number.parseInt(chapter, 10)}.VF`;
  if (chapter !== undefined && /verifica/i.test(text)) return `${Number.parseInt(chapter, 10)}.VC`;
  if (chapter !== undefined && /revis[ãa]o/i.test(text) && /exerc/i.test(text)) return `${Number.parseInt(chapter, 10)}.RE`;
  if (chapter !== undefined && /quentes/i.test(text)) return `${Number.parseInt(chapter, 10)}.PQ`;
  if (chapter !== undefined && /princ[ií]pios/i.test(text)) return `${Number.parseInt(chapter, 10)}.PS`;
  const section = /(\d+\.\d+)/.exec(text)?.[1];
  if (section !== undefined) return section.split(".").map((part) => String(Number.parseInt(part, 10))).join(".");
  return integerOf(text);
}

const hasText = (text: string): boolean => text.trim() !== "";

/** Quem é um bloco de respostas lido de uma vez só (a página inteira do *Guidorizzi*, que é imagem): a visão a lê, e o plano a reparte. */
export const isAnswerBlock = (item: Pick<ScanItem, "metadata">): boolean => item.metadata["answerBlock"] !== undefined;

/** Uma resposta de um exercício dentro do bloco: a seção, o número e o texto até o próximo número. */
export interface BlockAnswer {
  readonly group: string | null;
  readonly number: string;
  readonly text: string;
}

const SECTION_START = /^\s*\$?\s*(\d{1,2}\.\d{1,2})\s*\$?\s+(?=\$?\s*\d{1,3}\s*\.\s)/;
/** A seção sozinha numa linha: o "Exercícios 10.5" que o vol. 4 imprime onde a seção das respostas começa (ou, nos livros de física, só o capítulo: "Exercises 5"). */
const SECTION_ALONE = /^\s*(?:Exerc(?:[íi]cios|ises)\s+)?\$?\s*(\d{1,2}(?:\.(?:\d{1,2}(?:VF|T|P)?|S|RE|T|P))?)\s*\$?\s*$/;
const EXERCISE_START = /^\s*(\$?)\s*(\d{1,3})\s*\.\s*(.*)$/;

/**
 * A lista de fim de capítulo ("1.RE" de revisão, "1.S" de exercícios suplementares) vem logo depois das seções do capítulo a que
 * pertence, e o título que a visão lê dela (`Exercícios 1.RE`) não traz o capítulo quando o recorte abre nele: vale o capítulo
 * da última lista vista.
 */
function chapterOfEndList(key: string | null, previous: string | null): string | null {
  const end = /^\d+\.(RE|S)$/.exec(key ?? "");
  const chapter = /^(\d+)\./.exec(previous ?? "")?.[1];
  return end !== null && chapter !== undefined ? `${chapter}.${end[1]}` : key;
}

/**
 * Reparte a leitura de um bloco de respostas pelo número da seção ("1.2 1. a) …") e pelo número do exercício
 * ("2. a) …"): cada linha que abre com "N." começa a resposta do exercício N, e as outras continuam a anterior.
 * `section` é a seção em que o bloco anterior terminou, para a página que abre sem o número da seção.
 */
export function splitAnswerBlock(reading: string, section: string | null): { readonly answers: readonly BlockAnswer[]; readonly section: string | null } {
  const answers: { group: string | null; number: string; lines: string[] }[] = [];
  let current = section;
  for (const raw of reading.split("\n")) {
    let line = raw;
    const alone = SECTION_ALONE.exec(line);
    if (alone && /Exerc(?:[íi]cios|ises)/i.test(line)) {
      current = chapterOfEndList(groupKeyOf(alone[1]!), current);
      continue;
    }
    const head = SECTION_START.exec(line);
    if (head) {
      current = groupKeyOf(head[1]!);
      line = line.slice(head[0].length);
    }
    const start = EXERCISE_START.exec(line);
    if (start) {
      // "$1.$ texto": o cifrão que abre o número fecha logo depois dele, e não faz parte da resposta.
      const rest = start[1] === "" ? (start[3] ?? "") : (start[3] ?? "").replace(/^\$\s*/, "");
      const number = String(Number.parseInt(start[2]!, 10));
      const previous = answers.at(-1);
      // O mesmo número de novo, logo em seguida ("3. (a) …" e depois "3. (c) …"): a visão partiu a resposta em linhas, e é a mesma resposta.
      if (previous !== undefined && previous.group === current && previous.number === number && /^\(?[a-z]\)/.test(rest.trim())) previous.lines.push(rest);
      else answers.push({ group: current, number, lines: [rest] });
    } else if (answers.length > 0 && line.trim() !== "") {
      answers.at(-1)!.lines.push(line.trim());
    }
  }
  return {
    answers: answers.map((answer) => ({ group: answer.group, number: answer.number, text: answer.lines.join("\n").trim() })),
    section: current,
  };
}

/** A letra de um rótulo `a)`/`(a)`; os numerais e outras formas não têm. */
const letterOfLabel = (label: string | null): string | null => /^\(?([a-z])\)$/.exec(label?.trim() ?? "")?.[1] ?? null;

/**
 * O LaTeX da resposta: o que a pessoa revisou ou a visão leu, senão o que a geometria montou
 * (`latex` do perfil). O `answerLatex` sozinho só conhece o texto cru da camada, e numa fração
 * "3 / 2 / 𝑥" ele a escreveria em três linhas.
 */
function bodyOf(item: ScanItem): { readonly latex: string; readonly problem: string | null } | { readonly missing: string } {
  const own = item.reviewedLatex === null && item.reviewedText === null && item.mathResult === null;
  if (own && item.needsMath) return { missing: "a resposta precisa da visão e ainda não foi reconhecida" };
  const raw = own && item.latex !== null && item.latex.trim() !== "" ? item.latex.trim() : answerLatex(item, []);
  const text = raw.trim();
  if (!hasText(text)) return { missing: "a resposta não tem texto" };
  const problem = latexProblem(text);
  if (problem === null) return { latex: text, problem };
  // A resposta que é só uma conta, sem cifrões ("\ln x + C"): a visão não a abriu em matemática, e o comando cai fora
  // dela. Sem delimitador nenhum no texto, a conta inteira entra entre cifrões.
  if (/fora de matemática/.test(problem) && !/[$]|\\[(\[]/.test(text) && !/[A-Za-zÀ-ÿ]{4,} +[A-Za-zÀ-ÿ]{3,}/.test(text.replace(/\\[A-Za-z]+/g, " "))) {
    const wrapped = `$${text}$`;
    if (latexProblem(wrapped) === null) return { latex: wrapped, problem: null };
  }
  return { latex: text, problem };
}

export function planAnswerApproval(input: AnswerApprovalInput): AnswerApprovalPlan {
  const { items, book } = input;
  const steps: AnswerStep[] = [];
  const skipped: { itemId: string; reason: string }[] = [];

  const eligible = (item: ScanItem) =>
    isBookAnswer(item) &&
    !item.documentNodeId &&
    (item.reviewState === "APPROVED" || (input.includeSuggested && item.reviewState === "AUTO_ACCEPTABLE"));
  const answers = items.filter(eligible).sort((a, b) => a.sortOrder - b.sortOrder);

  if (book === null) {
    for (const item of answers) skipped.push({ itemId: item.id, reason: "não há livro para receber as respostas" });
    return { steps, skipped };
  }

  // O que cada item diz: uma resposta (a chave está no item) ou um bloco, que a leitura reparte pelos números.
  interface Piece {
    readonly item: ScanItem;
    readonly group: string | null;
    readonly number: string | null;
    /** O texto da peça do bloco; `null` na resposta de item só, cujo texto vem do próprio item. */
    readonly text: string | null;
    /** A resposta que o livro dá item por item (`metadata.answerLetter`, o comentário de cada item da ANPEC): a letra da subquestão que a recebe. */
    readonly letter: string | null;
  }
  const pieces: Piece[] = [];
  let carried: string | null = null;
  for (const item of answers) {
    if (!isAnswerBlock(item)) {
      const own = item.metadata["answerLetter"];
      pieces.push({ item, group: groupKeyOf(String(item.metadata["answerGroup"])), number: integerOf(item.number ?? item.originalLabel), text: null, letter: typeof own === "string" && /^[a-z]$/.test(own) ? own : null });
      continue;
    }
    const body = bodyOf(item);
    if ("missing" in body) {
      skipped.push({ itemId: item.id, reason: body.missing });
      continue;
    }
    const split = splitAnswerBlock(body.latex, carried);
    carried = split.section;
    if (split.answers.length === 0) skipped.push({ itemId: item.id, reason: "a leitura do bloco não tem nenhum exercício numerado" });
    for (const answer of split.answers) pieces.push({ item, group: answer.group, number: answer.number, text: answer.text, letter: null });
  }

  // A mesma resposta duas vezes na varredura (um número lido em dobro): nenhuma das duas vale.
  const perKey = new Map<string, Piece[]>();
  for (const piece of pieces) {
    const key = `${piece.group}|${piece.number}|${piece.letter ?? ""}`;
    perKey.set(key, [...(perKey.get(key) ?? []), piece]);
  }
  const repeated = new Set<Piece>();
  for (const group of perKey.values()) if (group.length > 1) group.forEach((piece) => repeated.add(piece));

  const written = new Set<string>();
  /** O bloco é marcado uma vez só: pelo primeiro passo que escreve alguma coisa. */
  const marked = new Set<string>();

  for (const piece of pieces) {
    const { item, group, number, letter: itemLetter } = piece;
    if (group === null || number === null) {
      skipped.push({ itemId: item.id, reason: "a resposta não tem o número do exercício e do item" });
      continue;
    }
    const shown = itemLetter === null ? `${group}-${number}` : `${group}-${number}${itemLetter}`;
    const where = `item ${number} do exercício ${group}`;
    if (repeated.has(piece)) {
      skipped.push({ itemId: item.id, reason: `há mais de uma resposta ${shown} nesta varredura` });
      continue;
    }

    const inGroup = book.questions.filter((question) => groupKeyOf(question.group ?? null) === group);
    const candidates = inGroup.filter((question) => integerOf(question.label) === number);
    if (candidates.length === 0) {
      skipped.push({
        itemId: item.id,
        reason: inGroup.length > 0 ? `o exercício ${group} de "${book.title}" não tem o item ${number}` : `não há exercício ${group} em "${book.title}"`,
      });
      continue;
    }
    if (candidates.length > 1) {
      skipped.push({ itemId: item.id, reason: `há ${candidates.length} itens ${number} no exercício ${group} de "${book.title}"` });
      continue;
    }
    const question = candidates[0]!;
    if (written.has(itemLetter === null ? question.nodeId : `${question.nodeId}|${itemLetter}`)) {
      skipped.push({ itemId: item.id, reason: `outra resposta já vai para o ${where}` });
      continue;
    }

    const body = piece.text === null ? bodyOf(item) : hasText(piece.text) ? { latex: piece.text.trim(), problem: latexProblem(piece.text.trim()) } : { missing: "a resposta não tem texto" };
    if ("missing" in body) {
      skipped.push({ itemId: item.id, reason: body.missing });
      continue;
    }
    if (body.problem !== null) {
      skipped.push({ itemId: item.id, reason: `o LaTeX da resposta não compila (${body.problem})` });
      continue;
    }
    // As figuras do comentário (o gráfico IS-LM entre as linhas): o ambiente `figure` entra no fim do texto do item, e o recorte passa à questão.
    const figures = items.filter((child) => child.kind === "FIGURE" && child.parentKey === item.key && child.reviewState !== "REJECTED").sort((a, b) => a.sortOrder - b.sortOrder);
    const text = [body.latex, ...figures.map(figureLatex)].filter(hasText).join("\n\n");

    // A Resposta que a questão já tem não se toca: foi escrita à mão, ou por esta mesma aprovação antes.
    const letterChildren = question.children.flatMap((child) => {
      const letter = letterOfLabel(child.label);
      return letter === null ? [] : [{ letter, child }];
    });
    const notes: string[] = [];
    let forParent = text;
    const forChildren = new Map<string, string>();
    if (itemLetter !== null) {
      // Resposta item por item (o comentário de cada item da ANPEC): vai só à subquestão da letra, sem repartir nada.
      const target = letterChildren.find((entry) => entry.letter === itemLetter);
      if (target === undefined) {
        skipped.push({ itemId: item.id, reason: `a questão ${group}-${number} de "${book.title}" não tem a subquestão ${itemLetter})` });
        continue;
      }
      forParent = "";
      forChildren.set(itemLetter, text);
    } else if (question.children.length > 0) {
      const names = question.children.map((child) => child.label ?? "?").join(" ");
      if (letterChildren.length !== question.children.length) {
        notes.push(`a questão tem subquestões que não são por letra (${names}): a resposta ficou inteira nela`);
      } else {
        const split = repartitionByLetters(text, letterChildren.map((entry) => entry.letter));
        if (split.ok) {
          forParent = [split.prefix, ...split.leftover].filter(hasText).join("\n\n");
          for (const [letter, piece] of split.byLetter) if (hasText(piece)) forChildren.set(letter, piece);
        } else {
          notes.push(`a questão tem subquestões (${names}) e a resposta não se reparte pelas letras: ficou inteira nela`);
        }
      }
    }

    const parts: AnswerPart[] = [];
    const field: "answer" | "solution" = item.metadata["answerField"] === "solution" ? "solution" : "answer";
    const add = (target: { nodeId: string; questionId: string; answerLatex?: string; solutionLatex?: string }, label: string, piece: string) => {
      if (hasText((field === "solution" ? target.solutionLatex : target.answerLatex) ?? "")) {
        notes.push(`${label} já tem ${field === "solution" ? "resolução" : "resposta"}`);
        return;
      }
      parts.push({ nodeId: target.nodeId, questionId: target.questionId, label, answerLatex: piece, field });
    };
    if (hasText(forParent)) add(question, shown, forParent);
    for (const { letter, child } of letterChildren) {
      const piece = forChildren.get(letter);
      if (piece !== undefined) add(child, `${shown} ${child.label ?? `${letter})`}`, piece);
    }
    if (parts.length === 0) {
      skipped.push({ itemId: item.id, reason: `o ${where} já tem ${field === "solution" ? "resolução" : "resposta"}` });
      continue;
    }

    written.add(itemLetter === null ? question.nodeId : `${question.nodeId}|${itemLetter}`);
    const first = !marked.has(item.id);
    marked.add(item.id);
    steps.push({
      itemIds: first ? [item.id, ...figures.map((figure) => figure.id)] : [],
      itemKey: item.key,
      shown,
      nodeId: question.nodeId,
      parts,
      anchors: item.regions.map((region) => ({ ...region, role: "ANSWER" as AnchorRole })),
      sourceText: piece.text ?? item.text,
      ownerQuestionId: question.questionId,
      figureAssetIds: figures.flatMap((figure) => (typeof figure.metadata["figureAsset"] === "string" ? [figure.metadata["figureAsset"]] : [])),
      notes,
    });
  }

  return { steps, skipped };
}
