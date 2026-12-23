import { describe, expect, it } from "vitest";

import { captureProfile } from "@modules/scan/domain/profiles";
import { AVILA3_LAYOUT } from "@modules/scan/domain/profiles/book-avila-calculo3-v1";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Cálculo*, vol. 3 (Geraldo Ávila). A estrutura sai inteira da planta de página, então as páginas do teste são só o tamanho delas: a lista 1.5 (p. 32 e 33), com a
 * instrução e a figura, e as respostas dela.
 */
const blank = (pageNumber: number): RawPage => ({ pageNumber, width: 593.76, height: 755.52, spans: [], graphics: [], pieces: [] }) as unknown as RawPage;
const pages = [32, 33].map((n) => buildLines(blank(n)));
const principal = buildProposal(pages, captureProfile("book-avila-calculo3-v1")!).items;
const byKey = new Map(principal.map((item) => [item.key, item]));
const answers = buildProposal(pages, captureProfile("book-avila-calculo3-respostas-v1")!).items;

describe("Ávila vol. 3: a lista, a figura e as respostas", () => {
  it("o exercício numerado dentro da seção vai à visão", () => {
    const exercise = byKey.get("QUESTION:1.5:9")!;
    expect(exercise.parentKey).toBe("GROUP:1.5");
    expect(exercise.needsMath).toBe(true);
    expect(exercise.regions.map((region) => region.pageNumber)).toEqual([32]);
  });

  it("o parágrafo sem número 'Use o desenvolvimento … Exercícios 10 a 14' é instrução dos seguintes, não continuação do 9", () => {
    expect(byKey.get("QUESTION:1.5:10")?.metadata["instructionRegions"]).toBe(1);
    expect(byKey.get("QUESTION:1.5:9")?.metadata["instructionRegions"]).toBeUndefined();
  });

  it("a Figura 1.22 é recortada sob o exercício 9 que a cita", () => {
    expect(byKey.get("QUESTION:1.5:9:F1")?.kind).toBe("FIGURE");
  });

  it("o bloco de respostas é um por seção", () => {
    expect(answers.find((item) => item.key === "ANSWER:1.5")?.metadata["answerGroup"]).toBe("1.5");
  });
});

describe("Ávila vol. 3: a planta de página", () => {
  const lists = AVILA3_LAYOUT.lists;

  it("41 listas, 694 exercícios numerados em sequência dentro de cada seção, sem seção repetida", () => {
    expect(lists).toHaveLength(41);
    expect(lists.flatMap((list) => list.exercises)).toHaveLength(694);
    expect(new Set(lists.map((list) => list.section)).size).toBe(41);
    for (const list of lists) expect(list.exercises.map((exercise) => exercise.n)).toEqual(list.exercises.map((_, at) => at + 1));
  });

  it("toda região tem área, e a instrução citada existe", () => {
    for (const list of lists) {
      for (const exercise of list.exercises) {
        expect(exercise.regions.length).toBeGreaterThan(0);
        if (exercise.instr !== null) expect(list.instructions[exercise.instr]).toBeDefined();
        for (const region of exercise.regions) {
          expect(region.box[2] - region.box[0]).toBeGreaterThan(10);
          expect(region.box[3] - region.box[1]).toBeGreaterThan(5);
        }
      }
    }
  });
});
