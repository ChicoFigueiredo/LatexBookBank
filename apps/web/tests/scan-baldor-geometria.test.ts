import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLines, type PageModel, type RawPage, type RawSpan } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import {
  chapterTitle,
  columnRegions,
  isCaption,
  itemAnchor,
  planChapters,
  readGeoPage,
  titlesAgree,
  zoneOfGeoPage,
  zonesOf,
} from "@modules/scan/domain/profiles/book-baldor-geometria-v1";
import { geometriaColorGraphics } from "@modules/scan/domain/profiles/geometria-color";
import { guardVision, plainWords } from "@modules/scan/domain/profiles/geometria-vision-guard";
import { geometriaItemPrompt, geometriaTeoriaPrompt } from "@modules/scan/domain/profiles/geometria-prompts";
import { brokenSignals, geometrySignals, subheadOf, theoremHeading } from "@modules/scan/domain/profiles/geometria-teoria";
import { buildVocabulary } from "@modules/scan/domain/profiles/aritmetica-teoria";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil da Geometría de Baldor (`book-baldor-geometria-v1`).
 *
 * Duas camadas, como o da Aritmética: páginas **reais** do livro (o texto do OCR e a cor, guardados em
 * `tests/fixtures/scan/geometria/pNNN.json`), que rodam em qualquer máquina; e a medição contra o PDF inteiro,
 * que só roda onde `GEOMETRIA_OCR_PDF` aponta para ele.
 */

const profile = captureProfile("book-baldor-geometria-v1")!;

const fixture = (n: number): PageModel => {
  const path = new URL(`./fixtures/scan/geometria/p${String(n).padStart(3, "0")}.json`, import.meta.url);
  return buildLines(JSON.parse(readFileSync(path, "utf8")) as RawPage);
};
const pagesOf = (...numbers: number[]): PageModel[] => numbers.map(fixture);
const itemsOf = (...numbers: number[]) => profile.buildItems!(pagesOf(...numbers));

const W = 108;
const H = 160.08;
const span = (text: string, x0: number, y: number, size = 2): RawSpan => ({ text, x0, x1: x0 + text.length * 1.2, baseline: y, size, fontName: "GlyphLessFont", endsLine: false });
const synthetic = (pageNumber: number, spans: readonly RawSpan[], graphics: RawPage["graphics"] = []): PageModel => buildLines({ pageNumber, width: W, height: H, spans, graphics });

describe("a página, lida do OCR e da cor", () => {
  it("lê o cabeçalho de capítulo da p. 100 com os acentos, e a faixa à direita", () => {
    const read = readGeoPage(fixture(100));
    expect(read.header?.kind).toBe("chapter");
    expect(read.header?.title).toBe("Segmentos proporcionales");
    expect(read.strip).toBe("right");
    expect(read.medals).toHaveLength(1);
  });

  it("a página de numeração ímpar do PDF tem a faixa à esquerda e o cabeçalho BALDOR", () => {
    const read = readGeoPage(fixture(99));
    expect(read.strip).toBe("left");
    expect(read.header?.kind).toBe("book");
  });

  it("a p. 16 tem três medalhões (6, 7 e 8) e duas caixas de exemplo, e nenhuma de exercício", () => {
    const read = readGeoPage(fixture(16));
    expect(read.medals).toHaveLength(3);
    expect(read.examples).toHaveLength(2);
    expect(read.boxes).toHaveLength(0);
  });

  it("a p. 58 tem a caixa de exercício com a aba, no pé da página", () => {
    const read = readGeoPage(fixture(58));
    expect(read.boxes).toHaveLength(1);
    expect(read.tabs).toHaveLength(1);
    expect(read.boxes[0]!.y0).toBeGreaterThan(H * 0.7);
  });

  it("acha a abertura do capítulo pelo rótulo e pelo título em versal", () => {
    const page = synthetic(29, [span("Capítulo II", 8, 60, 6), span("ÁNGULOS", 8, 72, 5), span("Es la abertura formada por dos semirrectas", 14, 90)]);
    const read = readGeoPage(page);
    expect(read.opening?.title).toBe("Ángulos");
    expect(read.opening?.chapter).toBe(2);
  });
});

describe("a cor da página (geometria-color)", () => {
  const pixels = (fill: (x: number, y: number) => readonly [number, number, number]) => {
    const [w, h] = [150, 222];
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [r, g, b] = fill(x, y);
        data.set([r, g, b, 255], (y * w + x) * 4);
      }
    }
    return { width: w, height: h, data };
  };

  it("acha o medalhão ardósia, a caixa limão e a caixa creme, cada uma no seu tipo", () => {
    const found = geometriaColorGraphics(
      pixels((x, y) => {
        if (x >= 136 && x < 146 && y >= 30 && y < 36) return [173, 190, 210]; // medalhão
        if (x >= 12 && x < 138 && y >= 100 && y < 140) return [252, 251, 194]; // exercício
        if (x >= 12 && x < 138 && y >= 150 && y < 175) return [240, 228, 168]; // exemplo
        return [255, 255, 255];
      }),
      { width: W, height: H },
    );
    expect(found.filter((g) => g.kind === "color-medal")).toHaveLength(1);
    expect(found.filter((g) => g.kind === "color-box")).toHaveLength(1);
    expect(found.filter((g) => g.kind === "color-example")).toHaveLength(1);
    expect(found.some((g) => g.kind === "color-page")).toBe(true);
  });

  it("o fundo azul-claro da figura não é medalhão", () => {
    const found = geometriaColorGraphics(pixels((x, y) => (x >= 136 && x < 146 && y >= 30 && y < 36 ? [210, 226, 250] : [255, 255, 255])), { width: W, height: H });
    expect(found.filter((g) => g.kind === "color-medal")).toHaveLength(0);
  });
});

describe("as peças do texto", () => {
  it("reconhece o subtítulo do teorema, com o erro do OCR, e só ele", () => {
    expect(subheadOf("Hipotesis")?.key).toBe("hipotesis");
    expect(subheadOf("Demostración")?.key).toBe("demostracion");
    expect(subheadOf("Construcción auxiliar. Prolonguemos AB y A'B'")?.rest).toBe("Prolonguemos AB y A'B'");
    expect(subheadOf("Tesis")?.label).toBe("Tesis");
    expect(subheadOf("Ejemplos de este caso son los siguientes")).toBeNull();
    expect(subheadOf("Nota que el triángulo es isósceles")).toBeNull();
  });

  it("reconhece o título de teorema com o número", () => {
    expect(theoremHeading("TEOREMA 31")).toEqual({ word: "TEOREMA", number: 31 });
    expect(theoremHeading("TEOREMAS 49")?.number).toBe(49);
    expect(theoremHeading("LEMA")).toEqual({ word: "LEMA", number: null });
    expect(theoremHeading("PUNTO")).toBeNull();
  });

  it("a legenda da figura não é texto", () => {
    expect(isCaption("— Figura 105 —")).toBe(true);
    expect(isCaption("— Ejercicio 3 —")).toBe(true);
    expect(isCaption("Figura 105 sobre la recta")).toBe(false);
  });

  it("o número do item é o do começo da linha", () => {
    expect(itemAnchor("3. Si AB || DE, demostrar")).toBe(3);
    expect(itemAnchor("| 12, Hallar el valor")).toBe(12);
    expect(itemAnchor("Si CD =3m")).toBeNull();
  });

  it("títulos de capítulo: o fragmento que a marca d'água deixa é o mesmo capítulo", () => {
    expect(titlesAgree("Funci tri étricas de", "Funciones trigonométricas de ángulos")).toBe(true);
    expect(titlesAgree("Perpendicularidad", "Perpendicularidad y paralelismo")).toBe(true);
    expect(titlesAgree("Ángulos en la circunferencia", "Semejanza de triángulos")).toBe(false);
  });

  it("o título de capítulo perde o lixo do fim e ganha maiúscula depois do ponto", () => {
    expect(chapterTitle("ÁNGULOS mn o")).toBe("Ángulos");
    expect(chapterTitle("Polígonos semejantes. medida de la circunferencia")).toBe("Polígonos semejantes. Medida de la circunferencia");
  });
});

describe("os sinais de que o OCR não leu", () => {
  it("a notação de geometria liga: segmento, ângulo, triângulo, paralelismo", () => {
    expect(geometrySignals("En los △ ABM, A BCN y ACDP: AM = BN = CP").length).toBeGreaterThan(0);
    expect(geometrySignals("Si AB || ED, demostrar que ZABC").join(" ")).toMatch(/notação/);
    expect(geometrySignals("sen A + cos B = 1").join(" ")).toMatch(/trigonom/);
  });

  it("prosa sem notação não liga", () => {
    expect(geometrySignals("La geometría estudia las propiedades de las figuras del espacio.")).toEqual([]);
  });

  it("o trecho quebrado liga: linhas curtas, buraco, palavra que o livro não tem", () => {
    const vocabulary = buildVocabulary(Array.from({ length: 6 }, () => "La suma de los ángulos interiores de un triángulo es igual a dos ángulos rectos"));
    const broken = brokenSignals([{ text: "Lados homólogoghd€" }, { text: "os de" }, { text: "Maralelogramos" }, { text: "ue són" }], { vocabulary, expectedLines: 10, prose: true });
    expect(broken.join(" ")).toMatch(/curtas/);
    expect(broken.join(" ")).toMatch(/faltam trechos/);
    const clean = brokenSignals([{ text: "La suma de los ángulos interiores de un triángulo" }, { text: "es igual a dos ángulos rectos de un triángulo" }], { vocabulary, expectedLines: 2, prose: true });
    expect(clean).toEqual([]);
  });
});

describe("o recorte da visão", () => {
  const geometry = new Map([[5, { pageNumber: 5, width: W, height: H, left: 8, right: 96, step: 4 }]]);

  it("nunca é uma linha só: tem ao menos três entrelinhas, e a largura da coluna inteira", () => {
    const regions = columnRegions(new Map([[5, { x0: 20, x1: 40, y0: 50, y1: 54 }]]), geometry);
    const box = regions[0]!.box;
    expect(box.height * H).toBeGreaterThanOrEqual(12 - 0.01);
    expect(box.width * W).toBeGreaterThan(85);
  });

  it("os prompts de geometria falam de segmento, ângulo e marca d'água, e proíbem completar", () => {
    const teoria = geometriaTeoriaPrompt();
    expect(teoria).toMatch(/overline\{AB\}/);
    expect(teoria).toMatch(/opentor\.com/);
    expect(teoria).toMatch(/NUNCA complete/);
    expect(geometriaItemPrompt("4")).toMatch(/item de número 4/);
    expect(geometriaItemPrompt(null)).toMatch(/R\./);
  });
});

describe("a estrutura: o teorema da p. 99 a 101", () => {
  const items = itemsOf(99, 100, 101);
  const sections = items.filter((item) => item.kind === "SECTION");

  it("abre o capítulo IX com o título do cabeçalho", () => {
    const chapters = items.filter((item) => item.kind === "CHAPTER");
    expect(chapters).toHaveLength(1);
    expect(chapters[0]!.title).toBe("Segmentos proporcionales");
    expect(chapters[0]!.number).toBe("I");
  });

  it("os teoremas 30 e 31 são seções, e o enunciado em frase não vira uma terceira", () => {
    expect(sections.map((section) => section.title).filter((title) => /^Teorema/.test(title ?? ""))).toEqual(["Teorema 30", "Teorema 31"]);
    expect(sections.filter((section) => section.title === "Teorema")).toHaveLength(0);
  });

  it("cada parte da demonstração é um trecho do corpo da seção, com a parte dita", () => {
    const t31 = sections.find((section) => section.title === "Teorema 31")!;
    const parts = items.filter((item) => item.kind === "CONTENT" && item.parentKey === t31.key).map((item) => item.metadata["theoremPart"]);
    expect(parts).toEqual(expect.arrayContaining(["hipotesis", "tesis", "construccion"]));
  });

  it("tudo o que tem notação vai à visão, com o prompt de geometria, o recorte da coluna e a resolução nativa", () => {
    const hip = items.find((item) => item.kind === "CONTENT" && item.metadata["theoremPart"] === "hipotesis" && item.pageNumber === 100)!;
    expect(hip.needsMath).toBe(true);
    expect(hip.metadata["visionPrompt"]).toBe("geometria-teoria");
    expect(hip.metadata["visionDpi"]).toBe(600);
    expect(hip.regions[0]!.box.width * W).toBeGreaterThan(85);
    expect(hip.evidence.join(" ")).toMatch(/notação de geometria/);
  });

  it("o trecho em que a marca d'água cobriu o texto (p. 29) vai para a visão", () => {
    const lost = itemsOf(29, 30).filter((item) => item.kind === "CONTENT" && item.evidence.some((line) => /faltam trechos|não leu/.test(line)));
    expect(lost.length).toBeGreaterThan(0);
    for (const item of lost) expect(item.needsMath).toBe(true);
  });

  it("nenhum item fica sem região", () => {
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });
});

describe("a caixa de exemplo e as seções da p. 16", () => {
  const items = itemsOf(14, 15, 16);

  it("o capítulo I abre na abertura (p. 14) e os títulos lidos conferem com o vocabulário", () => {
    expect(items.find((item) => item.kind === "CHAPTER")?.pageNumber).toBe(14);
    const titles = items.filter((item) => item.kind === "SECTION").map((item) => item.title);
    expect(titles).toContain("Teorema recíproco");
    expect(titles).toContain("Lema");
  });

  it("o medalhão cujo título o OCR não leu fica sem título e em revisão, sem inventar", () => {
    const untitled = items.filter((item) => item.kind === "SECTION" && item.title === null);
    expect(untitled.length).toBeGreaterThan(0);
    for (const section of untitled) expect(String(section.metadata["captureReview"])).toMatch(/título|vocabulário/);
  });

  it("o exemplo em caixa creme é um trecho do corpo, lido pela cor", () => {
    expect(items.some((item) => item.kind === "CONTENT" && item.metadata["box"] === "ejemplo")).toBe(true);
  });
});

describe("os exercícios", () => {
  it("p. 121: um grupo, quatro questões numeradas, com a resposta no item 3", () => {
    const items = itemsOf(121, 122);
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toBe("Ejercicios");
    const questions = items.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key);
    expect(questions.map((question) => question.number).slice(0, 4)).toEqual(["1", "2", "3", "4"]);
    expect(questions[2]!.metadata["answerMark"]).toBe("R.");
    expect(questions[0]!.metadata["visionPrompt"]).toBe("geometria-item");
    expect(questions[0]!.metadata["captureGuard"]).toBe(1);
  });

  it("p. 58: o item 1 sem número lido vira o 1 pela sequência, com o R. e em revisão", () => {
    const items = itemsOf(58);
    const question = items.find((item) => item.kind === "QUESTION")!;
    expect(question.number).toBe("1");
    expect(question.metadata["answerMark"]).toBe("R.");
    expect(String(question.metadata["captureReview"])).toMatch(/sequência/);
  });

  it("a caixa sem aba, no alto, continua o grupo da página anterior (p. 58 → 59)", () => {
    const items = itemsOf(58, 59);
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP")).toHaveLength(1);
    const numbers = items.filter((item) => item.kind === "QUESTION").map((item) => Number(item.number));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(numbers.length).toBeGreaterThan(1);
  });

  it("o grupo diz quais itens a sequência mostra e o OCR não leu", () => {
    const items = itemsOf(58, 59);
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    const numbers = new Set(items.filter((item) => item.kind === "QUESTION").map((item) => Number(item.number)));
    const max = Math.max(...numbers);
    const missing = Array.from({ length: max }, (_, i) => i + 1).filter((n) => !numbers.has(n));
    expect(String(group.metadata["missingItems"] ?? "")).toBe(missing.join(","));
  });
});

describe("o guia Ejercicios adicionales (E-nn)", () => {
  // O guia só vale depois de 100 páginas do corpo: as do meio são de enchimento.
  const filler = Array.from({ length: 396 }, (_, i) => synthetic(101 + i, [span("Texto del cuerpo del libro de geometría", 14, 40)]));
  const items = profile.buildItems!([fixture(100), ...filler, ...pagesOf(497, 498, 500, 502)]).filter((item) => item.pageNumber >= 497);

  it("o apêndice é um capítulo E, e cada ficha com (pp. a-b) é um grupo", () => {
    expect(items.find((item) => item.kind === "CHAPTER")?.number).toBe("E");
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.title)).toEqual([
      "Ejercicios adicionales (pp. 1-6)",
      "Ejercicios adicionales (pp. 7-10)",
      "Ejercicios adicionales (pp. 10-12)",
      "Ejercicios adicionales (pp. 12-14)",
    ]);
  });

  it("não há resposta ligada a nada: as fichas dizem que o Respuesta está em branco", () => {
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThan(0);
    for (const question of questions) {
      expect(question.metadata["answerMark"]).toBeUndefined();
      expect(question.metadata["answerless"]).toBe(1);
    }
  });

  it("a linha Respuesta fecha o item: o seguinte é outra questão, com ou sem número lido", () => {
    const group = items.find((item) => item.title === "Ejercicios adicionales (pp. 10-12)")!;
    const questions = items.filter((item) => item.kind === "QUESTION" && item.parentKey === group.key);
    expect(questions.length).toBeGreaterThanOrEqual(2);
    expect(questions[0]!.text).not.toMatch(/Respuesta/);
  });
});

describe("as zonas do livro", () => {
  const body = (n: number, kind: "chapter" | "book" = "chapter"): PageModel =>
    synthetic(n, kind === "chapter" ? [span("CAPÍTULO IX", 8, 9), span("Segmentos proporcionales", 40, 9), span("Texto del cuerpo del libro de geometría", 8, 40)] : [span("BALDOR GEOMETRÍA Y TRIGONOMETRÍA", 45, 9), span("Texto del cuerpo del libro de geometría", 14, 40)]);

  it("as tabelas, os repasos e o guia começam onde a página diz, e o corpo duas páginas antes do primeiro cabeçalho", () => {
    const pages = [
      ...Array.from({ length: 120 }, (_, i) => body(16 + i, i % 2 === 0 ? "chapter" : "book")),
      synthetic(136, [span("TABLAS MATEMÁTICAS", 8, 40)]),
      synthetic(137, [span("T-5", 5, 9), span("BALDOR GEOMETRÍA Y TRIGONOMETRÍA", 45, 9)]),
      synthetic(150, [span("Repaso 1 de Álgebra", 30, 30)]),
      synthetic(160, [span("(pp. 10-12)", 51, 19, 4)]),
    ];
    const zones = zonesOf(pages.map(readGeoPage));
    expect(zones).toEqual({ body: 16, tables: 136, review: 150, guide: 160 });
    expect(zoneOfGeoPage(zones, 100)).toBe("body");
    expect(zoneOfGeoPage(zones, 140)).toBe("tables");
    expect(zoneOfGeoPage(zones, 155)).toBe("review");
    expect(zoneOfGeoPage(zones, 170)).toBe("guide");
  });

  it("os capítulos saem do título do cabeçalho, em sequência, e a abertura sem cabeçalho abre o capítulo", () => {
    const header = (n: number, title: string) => synthetic(n, [span("CAPÍTULO IV", 8, 9), span(title, 40, 9), span("Texto del cuerpo", 8, 40)]);
    const reads = [
      header(20, "Ángulos"),
      synthetic(21, [span("BALDOR GEOMETRÍA Y TRIGONOMETRÍA", 45, 9), span("Texto", 14, 40)]),
      header(22, "Ángulos"),
      synthetic(23, [span("Texto de ilustración sin cabecera", 14, 40)]),
      header(24, "Triángulos y generalidades"),
      synthetic(25, [span("BALDOR GEOMETRÍA Y TRIGONOMETRÍA", 45, 9), span("Texto", 14, 40)]),
      header(26, "Triángulos y generalidades"),
    ].map(readGeoPage);
    const zones = zonesOf(reads);
    const plans = planChapters(reads, zones, buildVocabulary(["Ángulos", "Ángulos", "Triángulos y generalidades", "Triángulos y generalidades"]));
    expect(plans.map((plan) => [plan.number, plan.title])).toEqual([
      [1, "Ángulos"],
      [2, "Triángulos y generalidades"],
    ]);
    // A página 23 não tem cabeçalho e antecede o primeiro cabeçalho do capítulo seguinte (24): a abertura.
    expect(plans[1]!.start).toBe(23);
  });

  it("o perfil não é escolhido para um livro que não é de geometria", () => {
    const aritmetica = [synthetic(40, [span("CAPÍTULO V", 8, 9), span("Relaciones de igualdad", 40, 9), span("BALDOR ARITMÉTICA", 45, 9), span("1. Establecer la relación entre 3 y 5. R. 3<5", 14, 40)])];
    const geometria = pagesOf(99, 100, 101);
    const own = rankProfiles(geometria);
    expect(own[0]!.id).toBe("book-baldor-geometria-v1");
    const other = rankProfiles(aritmetica);
    expect(other.find((ranked) => ranked.id === "book-baldor-geometria-v1")!.score).toBeLessThan(0.5);
  });
});

describe("a trava da visão (geometria-vision-guard)", () => {
  const page = "Los ángulos adyacentes suman dos rectos. Los ángulos opuestos por el vértice son iguales entre sí.";
  const vocabulary = buildVocabulary(Array.from({ length: 4 }, () => "transversales homologos paralelas triangulo semejante ángulos"));
  const base = { ocr: "Los angulos adyacentes suman dos rectos", pageText: page, vocabulary };

  it("conta só as palavras de quatro letras ou mais, fora da matemática", () => {
    expect(plainWords("Si $\\overline{AB} = 3$ entonces \\angle ABC es recto")).toEqual(["entonces", "recto"]);
  });

  it("aceita a leitura da visão que só repete o que a página e o livro têm", () => {
    const verdict = guardVision({ ...base, vision: "Los ángulos adyacentes suman dos ángulos rectos, con transversales paralelas." });
    expect(verdict.use).toBe("vision");
  });

  it("descarta a visão com três palavras que não estão em lugar nenhum", () => {
    const verdict = guardVision({ ...base, vision: "Los ángulos adyacentes suman elefantes volando sobre montañas." });
    expect(verdict.use).toBe("ocr");
    expect(verdict.added).toEqual(expect.arrayContaining(["elefantes", "volando", "montanas"]));
  });

  it("descarta a frase de meta e a resposta vazia", () => {
    expect(guardVision({ ...base, vision: "La imagen no contiene texto legible." }).use).toBe("ocr");
    expect(guardVision({ ...base, vision: "I'm sorry, I cannot read this." }).use).toBe("ocr");
    expect(guardVision({ ...base, vision: "Los ángulos adyacentes suman dos rectos. R. No hay respuesta impresa." }).use).toBe("ocr");
    expect(guardVision({ ...base, vision: "  " }).reasons[0]).toMatch(/nada/);
  });

  it("descarta a leitura que só trouxe o número e a linha Respuesta, e o R. do item sem resposta", () => {
    expect(guardVision({ ...base, vision: "1. Respuesta:" }).use).toBe("ocr");
    const circles = "1. Circunferencias tangentes interiormente\nR. 3";
    expect(guardVision({ ...base, ocr: "", pageText: "Circunferencias tangentes interiormente", vision: circles }).use).toBe("vision");
    expect(guardVision({ ...base, ocr: "", pageText: "Circunferencias tangentes interiormente", vision: circles, answerless: true }).use).toBe("ocr");
  });

  it("descarta a visão com o dobro das palavras que o recorte comporta", () => {
    const long = Array.from({ length: 40 }, () => "ángulos adyacentes suman rectos").join(" ");
    const verdict = guardVision({ ...base, vision: long });
    expect(verdict.use).toBe("ocr");
    expect(verdict.reasons.join(" ")).toMatch(/comporta/);
  });

  it("o tamanho esperado do recorte deixa passar a leitura longa de um OCR quebrado", () => {
    const long = Array.from({ length: 20 }, () => "ángulos adyacentes suman rectos").join(" ");
    expect(guardVision({ ...base, vision: long }).use).toBe("ocr");
    expect(guardVision({ ...base, vision: long, expectedWords: 60 }).use).toBe("vision");
  });
});

/**
 * A medição contra o PDF OCR inteiro: `GEOMETRIA_OCR_PDF` aponta para ele (630 páginas). Fora da máquina de
 * quem o gerou, o teste é pulado. Os números abaixo são os do livro lido sem visão (2026-12-06).
 */
const OCR_PDF = process.env["GEOMETRIA_OCR_PDF"] ?? "";
describe.skipIf(OCR_PDF === "" || !existsSync(OCR_PDF))("a Geometría de Baldor OCR, contra o PDF real", () => {
  it("acha os 29 capítulos, as seções, as 90 fichas do guia, e nenhum item sem região", { timeout: 600_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(OCR_PDF)));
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
    const { items } = buildProposal(pages, profile);
    const chapters = items.filter((item) => item.kind === "CHAPTER");
    // Os 29 capítulos do livro (o prólogo da p. 462 diz "los 29 capítulos"), mais o apêndice E.
    expect(chapters.map((item) => item.number)).toEqual([...Array.from({ length: 29 }, (_, i) => i + 1).map(romanOf), "E"]);
    expect(chapters[8]!.title).toBe("Segmentos proporcionales");
    expect(items.filter((item) => item.kind === "SECTION").length).toBeGreaterThan(350);
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP" && /adicionales/.test(item.title ?? ""))).toHaveLength(90);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
    // As tabelas T-nn e os repasos R-nn não entram.
    expect(items.some((item) => item.pageNumber >= 431 && item.pageNumber <= 492)).toBe(false);
  });

  it("v2: a caixa de cada um dos 145 grupos vai inteira à visão, a 600 dpi, e os títulos melhoram sem inventar", { timeout: 600_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(OCR_PDF)));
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
    const { items } = buildProposal(pages, profile);
    const groups = items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups).toHaveLength(145);
    for (const group of groups) {
      expect(group.needsMath).toBe(true);
      expect(group.metadata["boxRead"]).toBe(1);
      expect(group.metadata["visionDpi"]).toBe(600);
      expect(["geometria-caja", "geometria-ficha"]).toContain(group.metadata["visionPrompt"]);
    }
    // As caixas do corpo vão em blocos de até 0,3 da página, as fichas do guia em blocos de até 0,5 (mais a folga do corte entre linhas).
    for (const group of groups) for (const region of group.regions) expect(region.box.height).toBeLessThanOrEqual(0.6);
    expect(groups.reduce((n, group) => n + group.regions.length, 0)).toBe(437);
    // As questões que o OCR segmentou só vão sozinhas à visão quando a leitura da caixa falha.
    expect(items.filter((item) => item.kind === "QUESTION" && item.needsMath)).toHaveLength(0);
    const sections = items.filter((item) => item.kind === "SECTION");
    expect(sections).toHaveLength(410);
    // v1: 175 sem título. O vocabulário do próprio livro ("Segundo caso. Teorema 22") recupera alguns; o resto fica em revisão.
    expect(sections.filter((item) => item.title === null).length).toBeLessThanOrEqual(171);
    expect(sections.filter((item) => item.title !== null && /[)|=\\[\](<>{}]/.test(item.title) && !/duvidoso/.test(String(item.metadata["captureReview"] ?? "")))).toEqual([]);
  });
});

function romanOf(value: number): string {
  const table: readonly (readonly [number, string])[] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let rest = value;
  let out = "";
  for (const [n, symbol] of table) {
    while (rest >= n) {
      out += symbol;
      rest -= n;
    }
  }
  return out;
}
