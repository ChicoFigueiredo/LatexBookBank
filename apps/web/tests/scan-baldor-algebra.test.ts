import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { readAlgebraPage } from "@modules/scan/domain/profiles/algebra-layout";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { composeMath, type MathSpan } from "@modules/scan/domain/spatial-math";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil da Álgebra de Baldor (`book-baldor-algebra-v1`), sobre o PDF DIGITAL "Nueva Imagen": a
 * prosa vem exata da camada de texto, a fórmula é refeita das fontes e das posições dos glifos, e só o
 * que a geometria não explica (chave de sistema, parêntese alto, fração dentro de fração) vai para a visão.
 *
 * As páginas da fixture são recortes **reais** do PDF (camada de texto, desenhos finos e gráficos de cor
 * da página renderizada), em `fixtures/scan/baldor-algebra.json`:
 * - `preliminares` — p. 8: a abertura sem número e as seções 1 a 3, com o box de história em duas colunas;
 * - `suma` — p. 43: o capítulo I, a história no alto e as seções 33 e 34;
 * - `sumaarmada` — p. 46: a soma em colunas, em que o traço da soma NÃO é fração;
 * - `ejercicio17` — p. 47: o Ejercicio 17 (30 itens em três colunas) e a seção 37;
 * - `resta` — p. 50: exemplos "N)" com "R.", a seção 40 e o Ejercicio 20;
 * - `continuacion` — pp. 200–201: o Ejercicio 118, de frações empilhadas, que passa para a página seguinte;
 * - `agrupacion` — p. 62: sinais de agrupação, o subtítulo "I." e a seção 47;
 * - `notables` — p. 100: o capítulo VI com a conta empilhada;
 * - `sistemas` — p. 325: o Ejercicio 177, de sistemas com a chave desenhada em glifos;
 * - `exponentes` — p. 410: expoentes negativos e fracionários, radicais e parênteses altos.
 */

const profile = captureProfile("book-baldor-algebra-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/baldor-algebra.json"), "utf8")) as Record<string, RawPage[]>;

const propose = (name: string) => buildProposal(fixture[name]!.map((raw) => buildLines(raw)), profile).items;
const ofKind = (items: readonly ProposedItem[], kind: string) => items.filter((item) => item.kind === kind);
const bodyOf = (items: readonly ProposedItem[], parent: ProposedItem) => items.filter((item) => item.kind === "CONTENT" && item.parentKey === parent.key);
const sectionNumbered = (items: readonly ProposedItem[], number: string) => items.find((item) => item.kind === "SECTION" && item.number === number)!;

describe("o perfil", () => {
  it("emite corpo, usa a visão com prompt próprio e lê a cor da página", () => {
    expect(profile.version).toBe(1);
    expect(profile.settings.emitContent).toBe(true);
    expect(profile.kinds).toContain("CONTENT");
    expect(profile.pixelGraphics?.dpi).toBe(36);
    const item = visionPromptFor("algebra-item", "");
    const theory = visionPromptFor("algebra-teoria", "");
    expect(item).toBeTruthy();
    expect(theory).toBeTruthy();
    expect(theory).not.toBe(item);
  });

  it("reconhece a página pelo cabeçalho Trajan e pela caixa de exercício", () => {
    const score = (name: string) => profile.score(fixture[name]!.map((raw) => buildLines(raw))).score;
    expect(score("ejercicio17")).toBeGreaterThan(0.3);
    expect(score("resta")).toBeGreaterThan(0.3);
  });
});

describe("a página lida pela geometria", () => {
  it("separa o cabeçalho, o número impresso (PDF − 3), as caixas creme e a margem das seções", () => {
    const read = readAlgebraPage(buildLines(fixture["ejercicio17"]![0]!));
    expect(read.printed).toBe(44);
    expect(read.boxes).toHaveLength(1);
    expect(read.margin.map((m) => m.value)).toContain(37);
  });

  it("a tela de cor: uma caixa creme só com aba, número ou item", () => {
    const read = readAlgebraPage(buildLines(fixture["suma"]![0]!));
    expect(read.boxes).toHaveLength(0);
  });
});

describe("a estrutura", () => {
  it("a abertura PRELIMINARES é um capítulo sem número, com as seções 1, 2 e 3", () => {
    const items = propose("preliminares");
    const chapters = ofKind(items, "CHAPTER");
    expect(chapters).toHaveLength(1);
    expect(chapters[0]!.number).toBeNull();
    expect(chapters[0]!.title).toBe("Preliminares");
    expect(ofKind(items, "SECTION").map((s) => [s.number, s.title])).toEqual([
      ["1", "ÁLGEBRA"],
      ["2", "CARÁCTER DEL ÁLGEBRA Y SU DIFERENCIA CON LA ARITMÉTICA"],
      ["3", "NOTACIÓN ALGEBRAICA"],
    ]);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });

  it("o capítulo I: o número romano, o título e a história que antecede a seção", () => {
    const items = propose("suma");
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.number).toBe("I");
    expect(chapter.title).toBe("Suma");
    const intro = items.find((item) => item.kind === "CONTENT" && item.parentKey === chapter.key)!;
    expect(intro.text).toContain("El Álgebra en el Antiguo Egipto");
    expect(ofKind(items, "SECTION").map((s) => s.number)).toEqual(["33", "34"]);
  });

  it("a teoria vira o corpo da seção, com a prosa exata da camada e a fórmula refeita", () => {
    const items = propose("suma");
    const body = bodyOf(items, sectionNumbered(items, "34"));
    expect(body.length).toBeGreaterThanOrEqual(4);
    const text = body.map((b) => b.text).join(" ");
    expect(text).toContain("En Aritmética, la suma siempre significa aumento");
    expect(body.some((b) => (b.latex ?? "").includes("$- 2x y - 3y$") || (b.latex ?? "").includes("- 2x - 3y"))).toBe(true);
    // A palavra partida na quebra de linha volta inteira no texto, e o LaTeX não inventa nada.
    expect(body.every((b) => !b.needsMath)).toBe(true);
  });

  it("o traço da soma armada não vira fração: a conta que a geometria não explica vai para a visão", () => {
    const items = propose("sumaarmada");
    const contents = items.filter((item) => item.kind === "CONTENT");
    expect(contents.some((item) => (item.latex ?? "").includes("\\frac{- 9x"))).toBe(false);
    expect(contents.some((item) => item.needsMath && item.latex === null)).toBe(true);
    // A prosa e a conta que se explicam continuam exatas.
    expect(contents.map((item) => item.text).join(" ")).toContain("Sumar 3x^2 − 4xy + y^2");
  });

  it("o exemplo numerado 'N)' com 'R.' vira um bloco, e a fração é refeita", () => {
    const items = propose("resta");
    const example = items.find((item) => item.kind === "CONTENT" && item.text.startsWith("6)"))!;
    expect(example.latex).toContain("\\frac{1}{2}ab");
    expect(example.latex).toContain("\\frac{3}{4}ab");
    expect(items.filter((item) => item.kind === "CONTENT" && /^\d\)/.test(item.text)).length).toBeGreaterThanOrEqual(5);
  });

  it("o subtítulo do capítulo e a seção da mesma página ficam no lugar", () => {
    const items = propose("agrupacion");
    const sub = ofKind(items, "SUBSECTION")[0]!;
    expect(sub.title).toBe("Supresión de signos de agrupación");
    expect(sub.parentKey).toBe(ofKind(items, "CHAPTER")[0]!.key);
    expect(sectionNumbered(items, "47").title).toBe("REGLA GENERAL PARA SUPRIMIR SIGNOS DE AGRUPACIÓN");
    // A frase com `[ ] { }` e o vínculo é prosa exata, sem fórmula inventada.
    const rule = items.find((item) => item.kind === "CONTENT" && item.text.startsWith("El paréntesis angular"))!;
    expect(rule.needsMath).toBe(false);
    expect(rule.text).toContain("el vínculo o barra");
  });

  it("o subtítulo em caixa-alta e o título de seção ficam distintos na p. 100", () => {
    const items = propose("notables");
    expect(ofKind(items, "CHAPTER")[0]!.number).toBe("VI");
    expect(ofKind(items, "SECTION").map((s) => s.number)).toEqual(["86", "87"]);
    expect(ofKind(items, "SUBSECTION")[0]!.title).toBe("Productos notables");
  });
});

describe("o Ejercicio", () => {
  it("o 17: a aba dá o número, e os 30 itens saem em ordem, com a instrução", () => {
    const items = propose("ejercicio17");
    const group = ofKind(items, "EXERCISE_GROUP")[0]!;
    expect(group.number).toBe("17");
    expect(group.text).toContain("Hallar la suma de:");
    expect(group.evidence.join(" ")).toContain("aba");
    const questions = items.filter((item) => item.parentKey === group.key);
    expect(questions.map((q) => Number(q.number))).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(questions[0]!.latex).toBe("1. $x^{2} + 4x; - 5x + x^{2}$");
    expect(questions[28]!.latex).toContain("a^{x- 1}");
    expect(questions.every((q) => q.metadata["visionPrompt"] === "algebra-item" && q.metadata["answerless"] === 1)).toBe(true);
    // O exercício está no capítulo, e a seção 37 que o segue na página é irmã dele, não mãe.
    expect(group.regions[0]!.pageNumber).toBe(47);
  });

  it("o 20: item com aspas de 'idem' lê o segundo termo, e os 15 itens vêm da coluna certa", () => {
    const items = propose("resta");
    const group = ofKind(items, "EXERCISE_GROUP")[0]!;
    expect(group.number).toBe("20");
    expect(group.text).toContain("De:");
    const questions = items.filter((item) => item.parentKey === group.key);
    expect(questions.map((q) => Number(q.number))).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(questions[0]!.text).toBe("1. −8 restar 5");
    expect(questions[13]!.latex).toBe("14. $11m^{2}$ ” $25 m^{2}$");
  });

  it("o exercício que passa para a página seguinte continua o mesmo, sem repetir o número", () => {
    const items = propose("continuacion");
    const group = ofKind(items, "EXERCISE_GROUP").find((g) => g.number === "118")!;
    expect(ofKind(items, "EXERCISE_GROUP")).toHaveLength(1);
    const questions = items.filter((item) => item.parentKey === group.key);
    expect(questions.map((q) => Number(q.number))).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    // O item 9 está na segunda página, e a fração de monômios sai refeita (numerador acima da linha do número).
    const nine = questions.find((q) => q.number === "9")!;
    expect(nine.regions[0]!.pageNumber).toBe(201);
    expect(nine.latex).toBe("9. $\\frac{12a^{2} b^{3}}{60a^{3} b^{5} x^{6}}$");
  });

  it("o sistema de equações da chave de glifos vira cases", () => {
    const items = propose("sistemas");
    const cases = items.filter((item) => item.kind === "QUESTION" && (item.latex ?? "").includes("\\begin{cases}"));
    expect(cases.length).toBeGreaterThanOrEqual(5);
    expect(cases.some((q) => q.latex === "3. $\\begin{cases} 4y + 3x = 8 \\\\ 8x - 9y = - 77 \\end{cases}$")).toBe(true);
    expect(cases.every((q) => !q.needsMath)).toBe(true);
  });

  it("o item que a geometria não explica vai para a visão, sem texto inventado", () => {
    const items = propose("exponentes");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThanOrEqual(25);
    expect(questions[0]!.needsMath).toBe(false);
    expect(questions[0]!.latex).toBe("16. $\\sqrt{a^{- 3}}$");
    const lost = questions.filter((q) => q.needsMath);
    expect(lost.length).toBeGreaterThan(0);
    for (const q of lost) {
      expect(q.latex).toBeNull();
      expect(q.metadata["captureNeedsVision"]).toBe(1);
      expect(q.regions.length).toBeGreaterThan(0);
    }
    // O item só de desenho (fração, parênteses altos) não passa por vazio.
    expect(questions.filter((q) => !q.needsMath).every((q) => q.text.replace(/^\d+\.\s*/, "").trim() !== "")).toBe(true);
  });
});

describe("composeMath com vocabulário", () => {
  const word = (text: string, x0: number, size = 10): MathSpan => ({ text, x0, x1: x0 + text.length * 5, baseline: 100, size, prose: false });

  it("a conjunção 'y' entre fórmulas fica texto, e a palavra curta do espanhol não vira produto", () => {
    const result = composeMath([word("la", 0), word("suma", 14), word("de", 40), word("x", 55), word("y", 64), word("z", 73)], [], { lexicon: true, words: ["la", "de"], linking: "yu" });
    expect(result?.latex).toContain("la suma de");
    expect(result?.latex).toContain("$x$ y $z$");
  });
});

/**
 * A medição contra o PDF digital de verdade: `BALDOR_ALGEBRA_PDF` aponta para ele (582 páginas). Fora
 * da máquina de quem o tem, o teste é pulado.
 */
const ALGEBRA_PDF = process.env["BALDOR_ALGEBRA_PDF"] ?? "";
describe.skipIf(ALGEBRA_PDF === "" || !existsSync(ALGEBRA_PDF))("a Álgebra de Baldor digital, contra o PDF real", () => {
  it("o livro todo: 40 capítulos, 305 Ejercicios sem buraco, seções 1…N sem salto", { timeout: 600_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(ALGEBRA_PDF)));
    const pages: PageModel[] = [];
    try {
      for (let n = 1; n <= pdf.pageCount; n++) {
        const raw = await pdf.readPage(n);
        const colors = profile.pixelGraphics!;
        const pixels = await pdf.readPixels!(n, colors.dpi);
        pages.push(buildLines({ ...raw, graphics: [...raw.graphics, ...colors.analyze(pixels, raw)] }));
      }
    } finally {
      await pdf.close();
    }
    const items = buildProposal(pages, profile).items;
    expect(ofKind(items, "CHAPTER")).toHaveLength(40);
    const groups = ofKind(items, "EXERCISE_GROUP");
    expect(groups.map((g) => Number(g.number))).toEqual(Array.from({ length: groups.length }, (_, i) => i + 1));
    expect(groups.length).toBe(305);
    const sections = ofKind(items, "SECTION").map((s) => Number(s.number));
    const jump = sections.findIndex((n, i) => n !== i + 1);
    expect(jump === -1 ? "sem salto" : `salto depois da seção ${sections[jump - 1]}: veio ${sections[jump]}`).toBe("sem salto");
    // O que vai para a visão é uma fatia pequena do livro, e nada some sem aviso.
    const questions = ofKind(items, "QUESTION");
    expect(questions.filter((q) => q.needsMath).length / questions.length).toBeLessThan(0.3);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });
});
