import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { MathRecognitionProvider, MathRecognitionRequest } from "@shared/ports/math-recognition";

import { createMathPass } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import { bodyPieceLatex } from "@modules/scan/domain/approval-latex";
import { isUnreconciledBox, parseBoxReading, reconcileBoxReadings } from "@modules/scan/domain/box-reading";
import { guardCapture } from "@modules/scan/domain/capture-guard";
import { readingProblem, trimAnswer, trimInvention, unitsOf, type ReadingContext } from "@modules/scan/domain/geometria-capture-guard";
import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { blockRegions, splitBlocks } from "@modules/scan/domain/profiles/book-baldor-geometria-v1";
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
    expect(cut.problems[0]).toMatch(/Hipótesis.*não está na página/);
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
    expect(parseBoxReading("7. Séptimo item largo\n8. Octavo").pieces).toHaveLength(0);
    expect(parseBoxReading("7. Séptimo item largo\n8. Octavo", { firstMax: 7 }).pieces).toHaveLength(2);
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

    expect(guardCapture(q("2. Hallar $x$ R. $4$")).problems.filter((problem) => !/sequência|OCR não/.test(problem))).toEqual([]);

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
