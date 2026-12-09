import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { escapeTex } from "./algebra-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-feynman-dicas-respostas-v1` — as "Respostas dos Exercícios" do fim das *Dicas de Física* (Feynman, Gottlieb e Leighton),
 * no mesmo PDF do livro (PDF pp. 165–168), em duas colunas (ADR 0017).
 *
 * Cada resposta abre com o número "N -M" do exercício (Humanist condensado de 8 pt, na margem da coluna) e vai até o próximo número da
 * mesma coluna; a coluna da esquerda lê-se antes da da direita. A resposta tem fórmula, fração e unidade: vai quase sempre à visão
 * (a camada traz símbolos de fontes matemáticas privadas); só a palavra solta ("Baixo", "Sim") vem da camada.
 *
 * A **chave** é a da questão de `book-feynman-dicas-v1`: `metadata.answerGroup` é o código da seção do capítulo 5 ("5.4" para os
 * exercícios "4-M") e o número é o do exercício. A aprovação não cria nó: grava a resposta na questão já aprovada.
 */

const PAD_X = 3;
const PAD_Y = 2;
const SPLIT_X = 230;
const TAG = /^(\d{1,2})\s*[-–]\s*(\d{1,2})$/;

const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();
const isTag = (s: TextSpan): boolean => /Humanist/.test(s.fontName) && s.size <= 9 && TAG.test(textOf(s));

interface Block {
  readonly group: string;
  readonly number: string;
  readonly pageNumber: number;
  readonly rect: { x0: number; y0: number; x1: number; y1: number };
  readonly spans: TextSpan[];
}

function textOfBlock(spans: readonly TextSpan[]): string {
  const rows: { baseline: number; spans: TextSpan[] }[] = [];
  for (const s of [...spans].sort((a, b) => a.baseline - b.baseline)) {
    const row = rows.find((r) => Math.abs(r.baseline - s.baseline) < 3);
    if (row) row.spans.push(s);
    else rows.push({ baseline: s.baseline, spans: [s] });
  }
  return rows
    .map((row) => row.spans.sort((a, b) => a.x0 - b.x0).map((s) => s.text).join("").replace(/\s+/g, " ").trim())
    .join(" ")
    .trim();
}

export function buildAnswers(pages: readonly PageModel[]): DraftItem[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const start = sorted.find((p) => p.lines.some((l) => l.size >= 14 && /^Respostas dos Exerc/.test(l.text.normalize("NFC").trim())));
  if (!start) return [];
  const blocks: Block[] = [];
  const last = new Map<string, number>();
  let finished = false;
  for (const page of sorted) {
    if (page.pageNumber < start.pageNumber || finished) continue;
    if (page.lines.some((l) => /^Créditos das Fotos$/.test(l.text.normalize("NFC").trim()))) {
      finished = true;
      continue;
    }
    const spans = page.lines.flatMap((l) => l.spans).filter((s) => s.text.trim() !== "" && s.baseline > 60);
    const body = spans.filter((s) => !(s.size >= 14));
    for (const right of [false, true]) {
      const column = body.filter((s) => ((s.x0 + s.x1) / 2 >= SPLIT_X) === right);
      const tags = column.filter(isTag).sort((a, b) => a.baseline - b.baseline);
      const bottom = column.length === 0 ? 0 : Math.max(...column.map((s) => s.y1)) + 1;
      tags.forEach((tag, index) => {
        const m = TAG.exec(textOf(tag))!;
        const section = Number.parseInt(m[1]!, 10);
        const group = `5.${section}`;
        let number = Number.parseInt(m[2]!, 10);
        // O número repetido (o "14 -7" impresso no lugar do "14 -9"): é o seguinte.
        const before = last.get(group) ?? 0;
        if (number <= before) number = before + 1;
        last.set(group, number);
        const y0 = tag.y1 + 0.5;
        const y1 = index + 1 < tags.length ? tags[index + 1]!.y0 - 1 : bottom;
        const inside = column.filter((s) => s !== tag && s.baseline >= y0 && s.y0 < y1 && !isTag(s));
        if (inside.length === 0) return;
        blocks.push({
          group,
          number: String(number),
          pageNumber: page.pageNumber,
          rect: { x0: Math.min(...inside.map((s) => s.x0)), y0: Math.min(tag.y1, ...inside.map((s) => s.y0)), x1: Math.max(...inside.map((s) => s.x1)), y1: Math.max(...inside.map((s) => s.y1)) },
          spans: inside,
        });
      });
    }
  }
  const byPage = new Map(sorted.map((p) => [p.pageNumber, p]));
  const used = new Set<string>();
  return blocks.map((block): DraftItem => {
    const page = byPage.get(block.pageNumber)!;
    const plain = textOfBlock(block.spans);
    // A resposta é curta e quase toda tem expoente, unidade ou fórmula que a camada perde ("14,8 m s" sem o "–1"): vai sempre à visão.
    const math = plain !== "";
    const base = `ANSWER:${block.group}:${block.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${block.number}.`;
    const rect = { x0: block.rect.x0 - PAD_X, x1: block.rect.x1 + PAD_X, y0: block.rect.y0 - PAD_Y, y1: block.rect.y1 + PAD_Y };
    const regions: ProposedRegion[] = [{ pageNumber: block.pageNumber, box: toNormalizedBox(rect, page), role: "PRIMARY" }];
    return {
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: block.number,
      title: null,
      pageNumber: block.pageNumber,
      printedPage: null,
      regions,
      text: `${label} ${plain}`.trim(),
      latex: math ? null : `${label} ${escapeTex(plain)}`.trim(),
      needsMath: math,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: math ? 0.6 : 0.92, continuity: 0.95 },
      evidence: [`exercício ${block.group.split(".")[1]}-${block.number} da seção ${block.group}`, math ? "visão: fórmula, fração ou unidade na resposta" : "texto da camada"],
      metadata: {
        answerGroup: block.group,
        exercise: block.group,
        answersTo: "QUESTION",
        visionPrompt: "feynman-resposta",
        visionDpi: 300,
        ...(math ? { captureNeedsVision: 1 } : {}),
      },
      lines: [],
    };
  });
}

export const bookFeynmanDicasRespostasV1: CaptureProfile = {
  id: "book-feynman-dicas-respostas-v1",
  version: 1,
  label: "Feynman — Dicas de Física (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respostas dos Exercícios" do fim do Dicas de Física (Feynman, Gottlieb e Leighton), em duas colunas: cada resposta abre com o número "N -M" do exercício e vai até o próximo. A resposta fica numa varredura própria e se liga à questão do capítulo 5 pela chave `<seção>:<número>`.',
  kinds: ["ANSWER"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let tags = 0;
    let titulo = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const first = line.spans.find((s) => s.text.trim() !== "");
        if (first && isTag(first)) tags++;
        if (line.size >= 14 && /^Respostas dos Exerc/.test(line.text.normalize("NFC").trim())) titulo++;
      }
    }
    return { score: Math.min(1, (titulo * 3 + tags) / (paginas * 8)), evidence: `${tags} números de exercício "N -M" e ${titulo} título "Respostas dos Exercícios" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: () => false,
  singleColumn: true,
  buildItems: buildAnswers,

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é o fim do Dicas de Física de Feynman, em português: as respostas dos exercícios, cada uma com o número "N -M".'),
};
