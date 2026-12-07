import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { MathRecognitionProvider, MathRecognitionRequest } from "@shared/ports/math-recognition";

import { createMathPass } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import { bodyPieceLatex, GEOMETRIA_VISION_REVIEW } from "@modules/scan/domain/approval-latex";
import { isUnreconciledBox, parseBoxReading, reconcileBoxReadings } from "@modules/scan/domain/box-reading";
import { guardCapture } from "@modules/scan/domain/capture-guard";
import { readingProblem, trimAnswer, trimInvention, unitsOf, type ReadingContext } from "@modules/scan/domain/geometria-capture-guard";
import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { blockRegions, caseHeading, splitBlocks } from "@modules/scan/domain/profiles/book-baldor-geometria-v1";
import { geometriaCajaPrompt, geometriaFichaPrompt } from "@modules/scan/domain/profiles/geometria-prompts";
import { buildProposal } from "@modules/scan/domain/structure";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * A *Geometría* de Baldor, versão 2 do perfil: a visão lê a caixa de exercícios inteira e os itens saem da
 * leitura; o que a visão inventa além do recorte é cortado; a visão lê a 600 dpi, só neste perfil.
 *
 * As leituras abaixo são **reais**: saíram do `gemma3:12b` na amostra da versão 1 (2026-12-06), sobre as páginas
 * 18, 197, 242 e 565 do livro.
 */

const profile = captureProfile("book-baldor-geometria-v1")!;
const fixture = (n: number): PageModel => buildLines(JSON.parse(readFileSync(new URL(`./fixtures/scan/geometria/p${String(n).padStart(3, "0")}.json`, import.meta.url), "utf8")) as RawPage);

const content = (over: Partial<ReadingContext> = {}): ReadingContext => ({ kind: "content", ocr: "", part: null, lines: null, answerless: false, number: null, ...over });
const question = (over: Partial<ReadingContext> = {}): ReadingContext => ({ kind: "question", ocr: "", part: null, lines: null, answerless: false, number: null, ...over });

// p. 18: o parágrafo certo, e depois o teorema que não existe na página.
const P18 =
  "Son cuerpos \\textbf{físicos} todas las cosas que nos rodean: libros, lápices, mesas, etc. Tienen forma y color; están hechos de una sustancia determinada y ocupan un lugar en el espacio.\n\nHay esquemas ideales de ciertos cuerpos físicos de los cuales la Geometría considera solamente su forma y tamaño. Son los cuerpos geométricos o sólidos (Fig. 5). Son los prismas, conos, esferas, etcétera.\n\nLos cuerpos sólidos tienen tres dimensiones:\n\nHipótesis\nSi dos rectas paralelas son cortadas por una secante, los ángulos formados en el mismo lado de la secante son suplementarios.\n\nTesis\n$\\angle 1 + \\angle 2 = 180^\\circ$\n\nDemostración\n$AH \\parallel BC$ (1)  Por hipótesis";
const P18_OCR = "NO sic -das las cosas que nos -\na , mesas, e . Tienen form\ne están ecos de una sustancia cales — Figura5\ny — u lugar en el espacio.\nma iertos cuerpos físi-\ncos e ocuales la Geometrí etría considera solamente a\nsu forma y tamaño. on los cuerpos geométricos o D\nsólidos os 5). Son los prismas, conos, esferas,\nLos cuerpos sólidos tienen tres dimensiones:";

describe("a trava corta o que a visão inventa além do recorte, e não descarta a leitura", () => {
  it("p. 18: fica o parágrafo certo, e a Hipótesis, a Tesis e a Demostración que não estão na página saem", () => {
    const cut = trimInvention(P18, content({ ocr: P18_OCR, lines: 8 }));
    expect(cut.text).toContain("Son cuerpos \\textbf{físicos}");
    expect(cut.text).toContain("Los cuerpos sólidos tienen tres dimensiones:");
    expect(cut.text).not.toMatch(/Hip[oó]tesis|Tesis|Demostraci/);
    expect(cut.problems).toHaveLength(1);
    expect(cut.problems[0]).toMatch(/Hipótesis.*não é deste recorte/);
  });

  it("o subtítulo que o próprio recorte tem não é invenção: a demostración da p. 197 fica inteira", () => {
    const text = "Demostración\n$\\angle AOC + \\angle BOC = \\angle BOA$ (1) Por suma de ángulos\n$\\angle BOA = 180^\\circ$ (2) Por ángulo llano";
    expect(trimInvention(text, content({ ocr: "Demostración\nAOC y BOC suma", part: "demostracion" })).text).toBe(text);
    // O OCR leu o subtítulo (com o erro de sempre): ele é do recorte, mesmo sem o perfil dizer a parte.
    expect(trimInvention("Hipótesis\n$AB \\parallel CD$\n\nTesis\n$\\angle 1 = \\angle 2$", content({ ocr: "Hipotesis AB CD\nTesis" })).problems).toEqual([]);
  });

  it("o parágrafo da p. 242 fica, e a hipótese e a demostración inventadas saem", () => {
    const text =
      "En efecto, si la recta $a$ cortara el plano $\\alpha$ en el punto $A$, trazando por este punto una paralela $c$ a la recta $b$, tendríamos por $A$ dos paralelas a una misma recta, lo cual es contrario al postulado de Euclides.\n\nHipótesis\n$\\overline{AB} \\parallel \\overline{CD}$\n\nTesis\n$\\angle BAC = \\angle ACD$\n\nDemostración\n$\\angle BAC = \\angle ACE (1)$";
    const cut = trimInvention(text, content({ ocr: "En efecto, si la recta a cortar\npunto A, trazando por este punto una pa-\nralela c a la recta b, tendríamo DS paralelas a una misma recta, lo cual es contrario\nal postulado de Euclides.", lines: 4 }));
    expect(cut.text).toMatch(/postulado de Euclides\.$/);
    expect(cut.problems[0]).toMatch(/Hipótesis/);
  });

  it("a borda não é invenção: a legenda da figura e o título da seção seguinte saem em silêncio", () => {
    const text = "El suplemento del $\\angle MON$ (Fig. 25) es $60^\\circ$ y el suplemento del $\\angle NOP$ es $120^\\circ$.\n\n**TEOREMA 2**\n\nDos ángulos adyacentes son suplementarios.\n\nFigura 26";
    const cut = trimInvention(text, content({ ocr: "El suplemento del MON es y el suplemento del NOP es" }));
    expect(cut.text).toBe("El suplemento del $\\angle MON$ (Fig. 25) es $60^\\circ$ y el suplemento del $\\angle NOP$ es $120^\\circ$.");
    expect(cut.problems).toEqual([]);
  });

  it("o recorte comporta tantas palavras quantas linhas × 13: o que passa disso é cortado, com o motivo", () => {
    const sentence = "Los lados homólogos de los triángulos semejantes son proporcionales entre sí.";
    const text = Array.from({ length: 10 }, () => sentence).join(" ");
    const cut = trimInvention(text, content({ ocr: "lados homologos", lines: 2 }));
    expect(unitsOf(cut.text).length).toBeLessThan(10);
    expect(cut.problems[0]).toMatch(/comporta/);
    // Sem linhas nem OCR para medir, não há orçamento: nada é cortado.
    expect(trimInvention(text, content()).problems).toEqual([]);
  });

  it("a frase sobre a imagem ('R. No hay respuesta impresa.') corta o item, sem perder o enunciado", () => {
    const text = "6. Si $\\overline{EA} \\perp \\overline{AC}$, demostrar que $\\triangle ABE \\sim \\triangle CDB$.\n\nR. No hay respuesta impresa.";
    const cut = trimInvention(text, question({ number: "6" }));
    expect(cut.text).toBe("6. Si $\\overline{EA} \\perp \\overline{AC}$, demostrar que $\\triangle ABE \\sim \\triangle CDB$.");
    expect(cut.problems[0]).toMatch(/sobre a imagem/);
  });

  it("a ficha do guia não imprime resposta: o R. inventado é cortado, o item fica", () => {
    const cut = trimAnswer("1. Circunferencias tangentes interiormente\n\nR. 3", { answerless: true });
    expect(cut.text).toBe("1. Circunferencias tangentes interiormente");
    expect(cut.problems[0]).toMatch(/não tem resposta impressa/);
    expect(trimAnswer("1. Hallar x R. 3", { answerless: false })).toEqual({ text: "1. Hallar x R. 3", problems: [] });
  });
});

describe("o que sobra do corte precisa valer", () => {
  it("LaTeX que o pdflatex recusa cai, com o motivo", () => {
    const problem = readingProblem("1. Hallar $\\frac{3}$ de la base", question({ number: "1" }));
    expect(problem?.soft).toBe(false);
    expect(problem?.message).toMatch(/não compila/);
  });

  it("o item tem de começar pelo número dele, ser um só e não vir vazio", () => {
    expect(readingProblem("3. Hallar x", question({ number: "2" }))?.message).toMatch(/começa no item 3/);
    expect(readingProblem("Hallar x", question({ number: "2" }))?.message).toMatch(/perdeu o número/);
    expect(readingProblem("2. Hallar x R. 4 3. Calcular y R. 5", question({ number: "2" }))?.message).toMatch(/itens grudados/);
    expect(readingProblem("2. Hallar x R. 4\n3. Calcular y R. 5", question({ number: "2" }))?.message).toMatch(/outro item/);
    expect(readingProblem("1. Respuesta:", question({ number: "1" }))?.message).toMatch(/não há texto/);
    expect(readingProblem("2. Hallar $x$ R. $4$", question({ number: "2" }))).toBeNull();
  });

  it("palavras que nem o OCR nem o livro têm: poucas só avisam, muitas derrubam", () => {
    const few = readingProblem("Los cuerpos bastaría invertir diferencias numerosas explicación", content({ ocr: "cuerpos" }));
    expect(few?.soft).toBe(true);
    const many = readingProblem("Zorbulante flimstrac quendoral prospedit mirtogal blentuzo viparent", content());
    expect(many?.soft).toBe(false);
  });
});

describe("a leitura da caixa, partida nos números", () => {
  it("separa os itens, confere a sequência e guarda a instrução", () => {
    const parsed = parseBoxReading("Hallar el área de:\n1. Un cubo de arista 2 cm. R. $24$ cm$^2$\n2. Un tetraedro de arista 2 cm. R. $4\\sqrt{3}$\n3. Un octaedro.\nde arista 6 cm. R. $72\\sqrt{3}$");
    expect(parsed.instruction).toBe("Hallar el área de:");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([1, 2, 3]);
    expect(parsed.pieces[2]!.text).toBe("3. Un octaedro.\nde arista 6 cm. R. $72\\sqrt{3}$");
    expect(parsed.missing).toEqual([]);
  });

  it("desgruda o item que a visão escreveu na mesma linha do anterior", () => {
    const parsed = parseBoxReading("1. Hallar el área de un cubo de 2 cm. R. $24$ 2. Hallar el área de un cubo de 3 cm. R. $54$ 3. Calcular la arista. R. 4 cm");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([1, 2, 3]);
    expect(parsed.pieces[0]!.text).toBe("1. Hallar el área de un cubo de 2 cm. R. $24$");
  });

  it("um salto na numeração é dito: o item que a visão pulou fica na lista dos que faltam", () => {
    const parsed = parseBoxReading("1. Primero item largo\n2. Segundo item largo\n4. Cuarto item largo\n5. Quinto item largo");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([1, 2, 4, 5]);
    expect(parsed.missing).toEqual([3]);
  });

  it("um número no meio do enunciado não abre item: só o seguinte da sequência", () => {
    const parsed = parseBoxReading("1. En el triángulo ABC, el lado mide\n7. cm y el ángulo mide 30 grados\n2. Segundo item largo");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([1, 2]);
    expect(parsed.pieces[0]!.text).toContain("7. cm");
  });

  it("o bloco que continua a caixa começa pelo número impresso (até o 3 abre a leitura; fora disso é texto)", () => {
    expect(parseBoxReading("2. Segundo item largo\n3. Tercer item largo").pieces.map((piece) => piece.number)).toEqual([2, 3]);
    // O número alto abre a leitura só se o seguinte vem logo depois (a caixa que continua a da página anterior).
    expect(parseBoxReading("7. Séptimo item largo\n8. Octavo").pieces).toHaveLength(2);
    expect(parseBoxReading("7. Séptimo item largo\nOtra frase del mismo trozo").pieces).toHaveLength(0);
    // A caixa que traz os itens 37 a 40 da página anterior e uma lista nova de 1 a 3 (p. 372): as duas listas saem, e a
    // instrução da lista nova não cola no item 40.
    const twoLists = parseBoxReading("37. $\\frac{a}{b} = 1$\n38. $\\cos 50 = 2$\n39. $\\sen 60 = 3$\n40. $\\sen 35 = 4$\n\nSimplificar transformando en producto:\n1. $sen(30 + x)$ R. $cos x$\n2. $sen(45 + x)$ R. $\\sqrt{2} sen x$\n3. $cos(45 + x)$ R. $\\sqrt{2} cos x$");
    expect(twoLists.pieces.map((piece) => piece.number)).toEqual([37, 38, 39, 40, 1, 2, 3]);
    expect(twoLists.pieces[3]!.text).not.toMatch(/Simplificar/);
    expect(twoLists.instruction).toBe("Simplificar transformando en producto:");
    expect(parseBoxReading("7. Séptimo item largo\n8. Octavo", { firstMax: 7 }).pieces).toHaveLength(2);
  });

  it("a lista que recomeça no 1 guarda a instrução dela, e não apaga a da primeira", () => {
    const parsed = parseBoxReading("Calcular:\n1. Primero item largo R. 1\n2. Segundo item largo R. 2\n3. Tercer item largo R. 3\n\nSimplificar transformando en producto:\n1. $sen(30 + x)$ R. $cos x$\n2. $sen(45 + x)$ R. $\\sqrt{2} sen x$");
    expect(parsed.instruction).toBe("Calcular:");
    expect(parsed.pieces.map((piece) => [piece.number, piece.list, piece.instruction])).toEqual([
      [1, 0, "Calcular:"],
      [2, 0, "Calcular:"],
      [3, 0, "Calcular:"],
      [1, 1, "Simplificar transformando en producto:"],
      [2, 1, "Simplificar transformando en producto:"],
    ]);
    // Sem instrução na lista que recomeça, ela fica sem (não herda a da primeira).
    const bare = parseBoxReading("Calcular:\n1. Primero item largo\n2. Segundo item largo\n1. Otro primero largo\n2. Otro segundo largo");
    expect(bare.pieces.map((piece) => piece.instruction)).toEqual(["Calcular:", "Calcular:", "", ""]);
  });

  it("a tabela de respostas ([TABLA]) não é item", () => {
    const parsed = parseBoxReading("Hallar las áreas de los triángulos oblicuángulos.\n[TABLA]");
    expect(parsed.table).toBe(true);
    expect(parsed.pieces).toEqual([]);
    expect(parsed.instruction).toBe("Hallar las áreas de los triángulos oblicuángulos.");
  });
});

/** Os itens da proposta, no estado em que a passada os recebe. */
function scanItems(pages: PageModel[]): ScanItem[] {
  return buildProposal(pages, profile).items.map((item, index) => ({
    ...item,
    id: `i${index}`,
    sortOrder: index,
    reviewedText: null,
    reviewedLatex: null,
    proposed: { kind: item.kind, parentKey: item.parentKey, title: item.title, originalLabel: item.originalLabel, number: item.number, regions: item.regions, text: item.text, latex: item.latex, confidence: item.confidence },
    origin: "SCAN" as const,
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
  }));
}

const reading = (latex: string) => ({ latex, confidence: null, alternatives: [], providerId: "fake", model: "gemma3:12b", durationMs: 9000, recognizedAt: "2026-12-06T00:00:00.000Z" });

describe("o perfil v2: a caixa de exercícios vai inteira à visão", () => {
  const items = scanItems([fixture(121), fixture(122)]);
  const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
  const children = items.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key);

  it("a versão é 2 e o grupo pede a caixa inteira, a 600 dpi, com o prompt da caixa", () => {
    expect(profile.version).toBe(2);
    expect(group.needsMath).toBe(true);
    expect(group.metadata["boxRead"]).toBe(1);
    expect(group.metadata["visionPrompt"]).toBe("geometria-caja");
    expect(group.metadata["visionDpi"]).toBe(600);
    expect(group.metadata["geoGuard"]).toBe(1);
    expect(group.regions.length).toBeGreaterThan(0);
  });

  it("as questões que o OCR separou não vão sozinhas à visão, mas guardam a trava e o prompt do item", () => {
    expect(children.length).toBeGreaterThan(0);
    for (const child of children) {
      expect(child.needsMath).toBe(false);
      expect(child.metadata["geoGuard"]).toBe(1);
      expect(child.metadata["visionPrompt"]).toBe("geometria-item");
    }
  });

  it("o trecho de teoria declara quantas linhas o recorte comporta, e a trava", () => {
    const theory = scanItems([fixture(99), fixture(100), fixture(101)]).filter((item) => item.kind === "CONTENT" && item.needsMath);
    expect(theory.length).toBeGreaterThan(0);
    for (const piece of theory) {
      expect(piece.metadata["visionLines"]).toBeGreaterThanOrEqual(1);
      expect(piece.metadata["geoGuard"]).toBe(1);
      expect(piece.metadata["visionDpi"]).toBe(600);
    }
  });

  it("a caixa grande é cortada em blocos, nos vãos entre as linhas, e cada bloco cabe no máximo", () => {
    const ys = [10, 16, 22, 28, 34, 40, 46, 52, 58, 64, 70, 76, 82, 88];
    const blocks = splitBlocks(8, 92, ys, 30);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    for (const [a, b] of blocks) expect(b - a).toBeLessThanOrEqual(30 * 1.2 + 0.01);
    expect(blocks[0]![0]).toBe(8);
    expect(blocks.at(-1)![1]).toBe(92);
    // Os blocos se encostam: nenhuma linha fica de fora.
    for (let i = 1; i < blocks.length; i++) expect(blocks[i]![0]).toBe(blocks[i - 1]![1]);
    // A caixa pequena é um bloco só.
    expect(splitBlocks(8, 30, ys, 30)).toEqual([[8, 30]]);
    const geometry = new Map([[5, { pageNumber: 5, width: 108, height: 160, left: 8, right: 100, step: 4 }]]);
    const regions = blockRegions(new Map([[5, { x0: 8, x1: 100, y0: 20, y1: 140 }]]), new Map([[5, ys]]), geometry, 0.3);
    expect(regions.length).toBeGreaterThanOrEqual(3);
    expect(regions.map((region) => region.role)).toEqual(regions.map((_, i) => (i === 0 ? "PRIMARY" : "CONTINUATION")));
  });

  it("o OCR que leu poucas linhas não faz o corte cair entre duas linhas do mesmo item (p. 122)", () => {
    // y em pt: "5." (19), "6." (57), "lados homólogos." (60), "8." (103), "establecer" (100): o vão de 3 pt é de um item só.
    const ys = [19, 57, 60, 100, 103];
    const loose = splitBlocks(15, 140, ys, 48);
    expect(loose.map(([, end]) => end)).toContain(58.5);
    const careful = splitBlocks(15, 140, ys, 48, 7);
    expect(careful.map(([, end]) => end)).not.toContain(58.5);
    for (const [a, b] of careful) expect(b - a).toBeLessThanOrEqual(48 * 1.2 + 0.01);
  });

  it("a ficha do guia pede o prompt da ficha e não tem resposta", () => {
    const guide = [fixture(100), ...Array.from({ length: 396 }, (_, i) => buildLines({ pageNumber: 101 + i, width: 108, height: 160.08, spans: [{ text: "Texto del cuerpo del libro de geometría", x0: 14, x1: 60, baseline: 40, size: 2, fontName: "GlyphLessFont", endsLine: false }], graphics: [] })), fixture(497), fixture(498), fixture(500), fixture(502)];
    const sheets = scanItems(guide).filter((item) => item.kind === "EXERCISE_GROUP" && item.pageNumber >= 497);
    expect(sheets.length).toBe(4);
    for (const sheet of sheets) {
      expect(sheet.metadata["visionPrompt"]).toBe("geometria-ficha");
      expect(sheet.metadata["answerless"]).toBe(1);
      expect(sheet.metadata["boxRead"]).toBe(1);
      expect(sheet.regions.length).toBeGreaterThan(0);
    }
  });

  it("os prompts da Geometría estão registrados (item, teoria, caixa e ficha)", () => {
    expect(visionPromptFor("geometria-item", "7")).toContain('"7."');
    expect(visionPromptFor("geometria-teoria", null)).toContain("marca d'água");
    expect(visionPromptFor("geometria-caja", null)).toBe(geometriaCajaPrompt());
    expect(visionPromptFor("geometria-ficha", null)).toBe(geometriaFichaPrompt());
    expect(geometriaCajaPrompt()).toMatch(/UM item por linha/);
    expect(geometriaCajaPrompt()).toContain("[TABLA]");
    expect(geometriaFichaPrompt()).toMatch(/NÃO escreva "R\."/);
  });

  it("repartir: cada questão recebe a fatia dela, a que o OCR não segmentou é criada, e o que falta é dito", () => {
    const box = {
      ...group,
      mathResult: reading("Calcular:\n1. Hallar el área de un cubo de 2 cm. R. $24$\n2. Hallar el área de un cubo de 3 cm. R. $54$\n4. Hallar la arista de un cubo. R. $4$ cm\n5. Calcular el volumen del cubo. R. $8$\n6. Calcular la diagonal. R. $3$\n7. Calcular la diagonal del cubo. R. $5$"),
    };
    const all = items.map((item) => (item.id === group.id ? box : item));
    expect(isUnreconciledBox(box)).toBe(true);
    let n = 0;
    const changes = reconcileBoxReadings(all, () => `novo${++n}`);
    const byId = new Map(changes.upserts.map((item) => [item.id, item]));

    const updatedGroup = byId.get(group.id)!;
    expect(updatedGroup.metadata["boxReconciled"]).toBe(1);
    // O 3 a leitura pulou; o 8 o OCR segmentou e a leitura acabou antes dele.
    expect(updatedGroup.metadata["missingItems"]).toBe("3,8");
    expect(String(updatedGroup.metadata["captureReview"])).toMatch(/não tem os itens 3, 8/);
    expect(updatedGroup.metadata["instruction"]).toBe("Calcular:");

    const first = byId.get(children[0]!.id)!;
    expect(first.mathResult?.latex).toBe("1. Hallar el área de un cubo de 2 cm. R. $24$");
    expect(first.metadata["answerMark"]).toBe("R.");
    expect(first.reviewState).toBe("NEEDS_REVIEW");
    expect(String(byId.get(children[1]!.id)!.metadata["captureReview"])).toMatch(/falta o item 3 logo depois/);

    // Os itens que o OCR não tinha nasceram da leitura, no lugar certo da ordem.
    const created = changes.upserts.filter((item) => item.id.startsWith("novo"));
    expect(created.map((item) => item.number)).toEqual(["7"]);
    for (const item of created) {
      expect(item.kind).toBe("QUESTION");
      expect(item.parentKey).toBe(group.key);
      expect(item.mathResult?.latex).toMatch(new RegExp(`^${item.number}\\.`));
      expect(item.regions[0]!.role).toBe("PRIMARY");
      expect(item.metadata["geoGuard"]).toBe(1);
    }
    const order = [...all.filter((item) => !byId.has(item.id)), ...changes.upserts].sort((a, b) => a.sortOrder - b.sortOrder);
    expect(new Set(order.map((item) => item.sortOrder)).size).toBe(order.length);
    const numbers = order.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key).map((item) => Number(item.number));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  });

  it("repartir: a lista que recomeça no 1 repete os números, mas cada questão criada tem a chave só dela, a instrução da lista e a ordem certa (Geometría, p. 191)", () => {
    const box = {
      ...group,
      mathResult: reading(
        "Calcular:\n1. Hallar el área de un cubo de 2 cm. R. $24$\n2. Hallar el área de un cubo de 3 cm. R. $54$\n3. Calcular la arista de un cubo. R. $4$ cm\n\nConstruir:\n1. Construir un triángulo equilátero.\n2. Construir un cuadrado.\n3. Construir un pentágono regular.",
      ),
    };
    const all = items.map((item) => (item.id === group.id ? box : item));
    const existing = new Set(all.map((item) => item.key));
    let n = 0;
    const changes = reconcileBoxReadings(all, () => `novo${++n}`);
    const created = changes.upserts.filter((item) => item.id.startsWith("novo"));
    const keys = created.map((item) => item.key);
    // Nenhuma chave repetida entre as criadas, nem contra as que já existem na execução.
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((key) => existing.has(key))).toEqual([]);
    // Os da segunda lista nascem da leitura (a questão do OCR é do primeiro item com o número), com a instrução da lista.
    const second = created.filter((item) => String(item.mathResult?.latex).includes("Construir"));
    expect(second.map((item) => item.number)).toEqual(["1", "2", "3"]);
    for (const item of second) {
      expect(item.metadata["instruction"]).toBe("Construir:");
      expect(item.parentKey).toBe(group.key);
    }
    // A primeira lista continua com a instrução dela, nas questões do OCR e nas criadas.
    const firstList = changes.upserts.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key && /^[123]\. (Hallar|Calcular)/.test(item.mathResult?.latex ?? ""));
    expect(firstList.length).toBe(3);
    for (const item of firstList) expect(item.metadata["instruction"]).toBe("Calcular:");
    // A ordem: depois do 3 da primeira lista vêm o 1, o 2 e o 3 da segunda, na ordem em que a visão os leu.
    const order = [...all.filter((item) => !changes.upserts.some((up) => up.id === item.id)), ...changes.upserts].sort((a, b) => a.sortOrder - b.sortOrder);
    expect(new Set(order.map((item) => item.sortOrder)).size).toBe(order.length);
    const read = order.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key && item.mathResult !== null).map((item) => item.mathResult!.latex.slice(0, 12));
    expect(read.slice(-3)).toEqual(["1. Construir", "2. Construir", "3. Construir"]);
    expect(read.indexOf("3. Construir")).toBeGreaterThan(read.findIndex((text) => text.startsWith("3. Calcular")));
    // Repartida uma vez: a segunda passada não cria nada de novo.
    const again = reconcileBoxReadings(all.map((item) => changes.upserts.find((up) => up.id === item.id) ?? item).concat(created), () => `de-novo`);
    expect(again.upserts).toEqual([]);
  });

  it("repartir: a leitura que não vale entra como texto sem o LaTeX dela (o `$` escapado quebrava a separação do R. e o pdflatex)", () => {
    // Os itens 1, 2, 4, 5 e 6 o OCR segmentou; o 7 não: ele nasce da leitura, e a leitura dele não compila.
    const box = {
      ...group,
      mathResult: reading("Calcular:\n1. Hallar el área de un cubo de 2 cm. R. $24$\n2. Hallar el área de un cubo de 3 cm. R. $54$\n4. Hallar la arista de un cubo. R. $4$ cm\n5. Calcular el volumen del cubo. R. $8$\n6. Calcular la diagonal. R. $3$\n7. Si $\\fantasma{AB} = 3$ y $\\overline{CD} > 2$, demostrar que $x$ es mayor. R. $\\frac{2}{3}$"),
    };
    let n = 0;
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? box : item)), () => `novo${++n}`);
    const bad = changes.upserts.find((item) => item.id.startsWith("novo") && item.number === "7")!;
    expect(bad.mathResult).toBeNull();
    expect(String(bad.metadata["captureReview"])).toMatch(/não compila/);
    // O que entra é o texto da leitura sem `$` nem comando: o "R." continua separável do enunciado.
    expect(bad.text).not.toMatch(/[$\\]/);
    expect(bad.text).toBe("7. Si AB = 3 y CD > 2, demostrar que x es mayor. R. 2/3");
  });

  it("a trava da visão: a linha de resposta lida como fórmula e o acento de seta que o amsmath tem", () => {
    const ctx = { kind: "question" as const, ocr: "", part: null, lines: null, answerless: true, number: "3" };
    // `\[ Respuesta: ____ \]` era "Missing { inserted" no pdflatex, e a trava não via.
    expect(readingProblem("3. ¿Cuándo se dice que dos triángulos son semejantes?\n\\[ Respuesta: ____ \\]", ctx)?.message).toMatch(/sem o que indexar/);
    expect(readingProblem("3. Demostrar que $x_1 + y^2 = 4$ en el triángulo dado.", ctx)).toBeNull();
    // `\overleftrightarrow` compila (amsmath): a reta AB não derruba a leitura.
    const line = readingProblem("3. Si $E$ es la intersección de $\\overline{CD}$ con $\\overleftrightarrow{AB}$, demostrar que $x$ existe.", ctx);
    expect(line?.message ?? "").not.toMatch(/overleftrightarrow/);
  });

  it("repartir: a caixa que continua a da página anterior abre num número alto (p. 122: itens 5 a 10) e é repartida do mesmo jeito", () => {
    const box = {
      ...group,
      mathResult: reading("5. Si $\\angle A = 1R$, demostrar que $\\triangle ABE \\sim \\triangle ACD$.\n6. Si $\\overline{EA} \\perp \\overline{AC}$, demostrar que $\\triangle ABE \\sim \\triangle CDB$.\n7. Si $\\overline{CA} \\perp \\overline{AD}$, demostrar que $\\triangle ABD \\sim \\triangle ACD$.\n8. Si tenemos: $\\angle A = 1R$."),
    };
    let n = 0;
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? box : item)), () => `novo${++n}`);
    const updated = changes.upserts.find((item) => item.id === group.id)!;
    expect(String(updated.metadata["captureReview"] ?? "")).not.toMatch(/nenhum item numerado/);
    const read = changes.upserts.filter((item) => item.kind === "QUESTION" && item.mathResult !== null).map((item) => item.number);
    expect(read).toEqual(expect.arrayContaining(["5", "6", "7", "8"]));
  });

  it("repartir: a ficha só de figuras (p. 624) não vira item: a visão leu valores soltos do desenho", () => {
    const sheet = { ...group, metadata: { ...group.metadata, answerless: 1 }, mathResult: reading("4. $2.5$\n5.\n\n1. $12 \\text{ cm}$\n2. $30 \\text{ cm}$\n3. $18 \\text{ cm}$") };
    let n = 0;
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? sheet : item)), () => `novo${++n}`);
    expect(changes.upserts.filter((item) => item.id.startsWith("novo"))).toEqual([]);
    expect(changes.upserts.every((item) => item.kind !== "QUESTION" || item.mathResult === null)).toBe(true);
    expect(String(changes.upserts.find((item) => item.id === group.id)!.metadata["captureReview"])).toMatch(/só tem figuras/);
  });

  it("repartir: a tabela de respostas que a visão leu como itens (p. 391) não vira item", () => {
    const table = { ...group, mathResult: reading("Hallar las áreas de los triángulos.\n1. $310.68$ R. 405\n2. $28.5$ R. 1,655\n3. 345 R. 345\n4. 2,590 R. 2,590") };
    let n = 0;
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? table : item)), () => `novo${++n}`);
    expect(changes.upserts.filter((item) => item.id.startsWith("novo"))).toEqual([]);
    expect(String(changes.upserts.find((item) => item.id === group.id)!.metadata["captureReview"])).toMatch(/tabela de respostas/);
  });

  it("repartir: a instrução da visão vale mais que a do OCR; sem ela, a do OCR fica dita como tal", () => {
    const withInstruction = { ...group, metadata: { ...group.metadata, instruction: "En el ndiente de acuerdo" }, mathResult: reading("Hallar el valor de:\n1. Un cubo de arista 2 cm. R. $24$\n2. Un cubo de arista 3 cm. R. $54$") };
    const a = reconcileBoxReadings(items.map((item) => (item.id === group.id ? withInstruction : item)), () => "x");
    expect(a.upserts.find((item) => item.id === group.id)!.metadata["instruction"]).toBe("Hallar el valor de:");
    expect(a.upserts.find((item) => item.id === children[0]!.id)!.metadata["instruction"]).toBe("Hallar el valor de:");
    const without = { ...withInstruction, mathResult: reading("1. Un cubo de arista 2 cm. R. $24$\n2. Un cubo de arista 3 cm. R. $54$") };
    const b = reconcileBoxReadings(items.map((item) => (item.id === group.id ? without : item)), () => "y");
    expect(String(b.upserts.find((item) => item.id === group.id)!.metadata["captureReview"])).toMatch(/instrução do bloco veio do OCR/);
  });

  it("repartir: a leitura da caixa que é tabela de respostas não vira item", () => {
    const box = { ...group, mathResult: reading("Hallar las áreas de los triángulos oblicuángulos.\n[TABLA]") };
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? box : item)), () => "x");
    const updated = changes.upserts.find((item) => item.id === group.id)!;
    expect(String(updated.metadata["captureReview"])).toMatch(/tabela de respostas/);
    expect(changes.upserts.every((item) => item.mathResult === null || item.id === group.id)).toBe(true);
  });

  it("repartir: o corte vale por item (R. inventado numa ficha sem resposta) e a leitura de uma caixa só é repartida uma vez", () => {
    const sheet = { ...group, metadata: { ...group.metadata, answerless: 1 }, mathResult: reading("1. Circunferencias tangentes interiormente\n\nR. 3\n2. Circunferencias exteriores") };
    const changes = reconcileBoxReadings(items.map((item) => (item.id === group.id ? sheet : item)), () => "n");
    const first = changes.upserts.find((item) => item.id === children[0]!.id)!;
    expect(first.mathResult?.latex).toBe("1. Circunferencias tangentes interiormente");
    expect(String(first.metadata["captureReview"])).toMatch(/não tem resposta impressa/);
    const again = reconcileBoxReadings(changes.upserts.length > 0 ? items.map((item) => changes.upserts.find((up) => up.id === item.id) ?? item) : items, () => "m");
    expect(again.upserts).toEqual([]);
  });
});

describe("a aprovação usa a trava da Geometría", () => {
  const items = scanItems([fixture(99), fixture(100), fixture(101)]);
  const piece = items.find((item) => item.kind === "CONTENT" && item.needsMath)!;
  const withReading = (latex: string): ScanItem => ({ ...piece, mathResult: reading(latex), metadata: { ...piece.metadata, visionLines: 4 } });

  it("o trecho de teoria cortado entra sem a invenção, com a linha % captura: <motivo> (p. N)", () => {
    const latex = bodyPieceLatex(withReading("Los lados de dos triángulos semejantes son proporcionales.\n\nHipótesis\n$AB \\parallel CD$\n\nTesis\n$\\angle 1 = \\angle 2$"));
    expect(latex).toMatch(/^% captura: .*Hipótesis.*\(p\. \d+\)\n/);
    expect(latex).toContain("Los lados de dos triángulos semejantes son proporcionales.");
    expect(latex).not.toMatch(/Tesis/);
  });

  it("o LaTeX que não compila cai para o texto do OCR escapado, com o motivo", () => {
    const latex = bodyPieceLatex(withReading("Los lados $\\frac{3}$ de la base"));
    expect(latex).toMatch(/^% captura: .*não compila/);
    expect(latex).not.toContain("\\frac{3}");
  });

  it("a leitura sem problema entra como está, sem marca", () => {
    const latex = bodyPieceLatex(withReading("Los lados de dos triángulos semejantes son proporcionales."));
    expect(latex).not.toMatch(/captura/);
  });

  it("o trecho que só a visão lê e que a visão não leu é avisado", () => {
    expect(bodyPieceLatex({ ...piece, mathResult: null })).toMatch(/^% captura: .*a visão não o leu/);
  });

  it("a questão ganha os motivos para a tag captura-revisar: R. na ficha, número trocado, itens grudados", () => {
    const base = scanItems([fixture(121), fixture(122)]).find((item) => item.kind === "QUESTION")!;
    const q = (latex: string, extra: Record<string, number> = {}): ScanItem => ({ ...base, number: "2", mathResult: reading(latex), metadata: { ...base.metadata, answerless: 0, ...extra } });

    expect(guardCapture(q("2. Hallar $x$ R. $4$")).problems.filter((problem) => !/sequência|OCR não|lida pela IA/.test(problem))).toEqual([]);

    // A leitura boa da visão, sem nenhum outro motivo, também é marcada (decisão do dono): a trava não vê raiz e fração erradas.
    const clean = guardCapture({ ...q("2. Hallar $x$ R. $4$"), metadata: { ...base.metadata, answerless: 0, captureReview: "" } });
    expect(clean.item.mathResult?.latex).toBe("2. Hallar $x$ R. $4$");
    expect(clean.problems).toEqual([GEOMETRIA_VISION_REVIEW]);

    const sheet = guardCapture(q("2. Circunferencias exteriores\n\nR. 3", { answerless: 1 }));
    expect(sheet.problems.join(";")).toMatch(/não tem resposta impressa/);
    expect(sheet.item.mathResult?.latex).toBe("2. Circunferencias exteriores");

    const wrong = guardCapture(q("5. Hallar $x$ R. $4$"));
    expect(wrong.item.mathResult).toBeNull();
    expect(wrong.problems.join(";")).toMatch(/começa no item 5.*entrou o texto do OCR/);

    const glued = guardCapture(q("2. Hallar $x$ R. $4$ 3. Hallar $y$ R. $5$"));
    expect(glued.item.mathResult).toBeNull();
    expect(glued.problems.join(";")).toMatch(/grudados/);
  });
});

describe("a visão lê a 600 dpi só quem pede", () => {
  const recognizer = (seen: MathRecognitionRequest[]): MathRecognitionProvider =>
    ({
      id: "fake",
      recognize: async (request: MathRecognitionRequest) => {
        seen.push(request);
        return { latex: "1. Hallar $x$ R. $4$\n2. Hallar $y$ R. $5$", confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 100, recognizedAt: "" };
      },
    }) as unknown as MathRecognitionProvider;

  const run = async (all: ScanItem[]) => {
    const seen: MathRecognitionRequest[] = [];
    const dpis: number[] = [];
    const saved = new Map<string, ScanItem>();
    const pdf = {
      renderRegion: async (_page: number, _box: unknown, dpi: number) => {
        dpis.push(dpi);
        return new Uint8Array([1]);
      },
    } as unknown as OpenedPdf;
    const pass = createMathPass(recognizer(seen), "m");
    await pass.run({
      run: {} as never,
      items: all,
      pdf,
      policy: "auto",
      save: async (changes) => {
        for (const item of changes.upserts) saved.set(item.id, item);
      },
      cancelled: async () => false,
    });
    return { seen, dpis, saved };
  };

  it("a Geometría: a caixa inteira, a 600 dpi, com o prompt da caixa; depois, as questões saem da leitura", async () => {
    const all = scanItems([fixture(121), fixture(122)]);
    const group = all.find((item) => item.kind === "EXERCISE_GROUP")!;
    const { seen, dpis, saved } = await run(all);
    expect(dpis.length).toBe(group.regions.length);
    expect(dpis.every((dpi) => dpi === 600)).toBe(true);
    expect(seen.every((request) => request.prompt === geometriaCajaPrompt())).toBe(true);
    // A leitura (uma por bloco) foi repartida: as duas primeiras questões têm a fatia delas.
    const questions = [...saved.values()].filter((item) => item.kind === "QUESTION" && item.parentKey === group.key);
    expect(questions.length).toBeGreaterThanOrEqual(2);
    expect(saved.get(group.id)!.metadata["boxReconciled"]).toBe(1);
    expect(questions.find((item) => item.number === "1")?.mathResult?.latex).toMatch(/^1\. Hallar/);
  });

  it("o perfil que não declara nada continua a 200 dpi", async () => {
    const plain: ScanItem = { ...scanItems([fixture(121), fixture(122)])[0]!, kind: "CONTENT", parentKey: null, metadata: { visionPrompt: "algebra-item" }, needsMath: true, mathResult: null, regions: [{ pageNumber: 1, role: "PRIMARY", box: { x: 0, y: 0, width: 1, height: 0.1 } }] };
    const { dpis } = await run([plain]);
    expect(dpis.length).toBeGreaterThan(0);
    expect(dpis.every((dpi) => dpi === 200)).toBe(true);
  });
});

describe("os títulos: o vocabulário do próprio livro, e título duvidoso fica em revisão", () => {
  it("o caso lido como está impresso: ordinal ou romano, e o teorema que vem junto", () => {
    expect(caseHeading("SEGUNDO CASO. TEOREMA 22")).toBe("Segundo caso. Teorema 22");
    expect(caseHeading("PRIMER CASO.")).toBe("Primer caso");
    expect(caseHeading("CASO II")).toBe("Caso II");
    expect(caseHeading("CASO XIV")).toBeNull();
    expect(caseHeading("Casos de semejanza de triángulos")).toBeNull();
    expect(caseHeading("DÉCIMO CASO")).toBeNull();
  });

  it("p. 72: o SEGUNDO CASO. TEOREMA 22 vira o título, sem o lixo do desenho que o OCR leu na linha de cima", () => {
    const section = buildProposal([fixture(72)], profile).items.filter((item) => item.kind === "SECTION").find((item) => /caso/i.test(item.title ?? ""));
    expect(section?.title).toBe("Segundo caso. Teorema 22");
  });

  it("título com sinal solto do OCR entra em revisão, e não como certo", () => {
    const sections = buildProposal([fixture(14), fixture(15), fixture(16)], profile).items.filter((item) => item.kind === "SECTION");
    for (const section of sections) {
      if (section.title !== null && !/duvidoso/.test(String(section.metadata["captureReview"] ?? ""))) expect(section.title).not.toMatch(/[)|=\\\][(<>{}]/);
    }
  });
});
