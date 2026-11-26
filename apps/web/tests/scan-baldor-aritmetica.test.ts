import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { splitBookAnswer, withBookParts, questionLatex } from "@modules/scan/domain/approval-latex";
import { planApproval } from "@modules/scan/domain/approval-plan";
import { buildLines, type PageModel, type RawPage, type RawSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { findAnswerMark, mathSignals, readRoman, readPage } from "@modules/scan/domain/profiles/book-baldor-aritmetica-v1";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil da Aritmética de Baldor (`book-baldor-aritmetica-v1`), sobre o PDF pesquisável: capítulos,
 * blocos "Ejercicio N", itens com "R." e o que o OCR faz com tudo isso.
 *
 * Duas camadas, como `scan-fme-resolucoes.test.ts`: páginas sintéticas, com a geometria que o
 * tesseract entrega (uma linha de base por linha, o lixo da faixa lateral na mesma linha do texto),
 * que rodam em qualquer máquina; e a medição contra um PDF OCR de verdade, que só roda onde
 * `BALDOR_OCR_PDF` aponta para ele.
 */

const profile = captureProfile("book-baldor-aritmetica-v1")!;

const W = 1262;
const H = 1789;
const span = (text: string, x0: number, y: number, size = 20): RawSpan => ({
  text,
  x0,
  x1: x0 + text.length * 9,
  baseline: y,
  size,
  fontName: "GlyphLessFont",
  endsLine: false,
});
const page = (pageNumber: number, spans: readonly RawSpan[]): PageModel => buildLines({ pageNumber, width: W, height: H, spans, graphics: [] } satisfies RawPage);

/** A página 52 em miniatura: cabeçalho com o V lido como Y, aba, círculo, lixo lateral e itens. */
const exercicio = () =>
  page(52, [
    span("CAPÍTULO Y", 136, 82, 24),
    span("Relaciones de igualdad y desigualdad", 322, 82, 24),
    span("51", 1166, 82, 24),
    // O lixo da faixa lateral e o círculo com o número do bloco.
    span("pas", 1145, 135, 16),
    span("19", 1123, 190, 24),
    span("| 1. Establecer la relación adecuada entre los números 3 y 5; 9 y 7.", 134, 202),
    span("R.3<5;:9>7", 841, 202),
    span("2. ¿Qué significa que el número m es igual a n?", 168, 256),
    span("R. Que el conjunto que", 906, 256),
    span("representa m es coordinable con el que representa n.", 194, 289),
    span("a", 1176, 380, 30),
    span("Ejercicio", 1176, 338, 30),
    span("3. En un colegio hay x dormitorios y y pupilos.", 168, 409),
    span("E", 1162, 409),
    span("acuerdo con la coordinación de los conjuntos.", 194, 443),
    span("R. Cuando el conjunto de", 890, 443),
    span("E", 1162, 443),
    // O número do item 4 se perdeu: o texto começa no recuo, em maiúscula, depois de uma resposta.
    span("Reparto x lápices entre los n alumnos de una clase dando uno a cada alumno.", 194, 495),
    span("R.x<n", 568, 529),
    span("5. Explique cuándo cierto número de personas es menor que otro.", 168, 581),
    span("R. Cuando el conjunto es coordinable.", 195, 615),
    span("www.FreeLibros.org", 8, 1752, 139),
  ]);

describe("a leitura da página", () => {
  const read = readPage(exercicio());

  it("lê o cabeçalho: o V que o OCR dá como Y volta a ser capítulo 5", () => {
    expect(read.header?.chapter).toBe(5);
    expect(read.header?.title).toBe("Relaciones de igualdad y desigualdad");
    expect(readRoman("XXV/")).toBe(26);
    expect(readRoman("MY")).toBeNull();
  });

  it("acha a aba e o número do círculo, e tira os dois do texto", () => {
    expect(read.tabs).toHaveLength(1);
    expect(read.tabs[0]).toMatchObject({ kind: "exercise", number: 19 });
    const texto = read.lines.map((line) => line.text).join("\n");
    expect(texto).not.toContain("Ejercicio");
    expect(texto).not.toMatch(/^19$/m);
  });

  it("filtra o lixo da faixa lateral, o rodapé e a moldura colada ao número", () => {
    const texto = read.lines.map((line) => line.text).join("\n");
    expect(texto).not.toContain("pas");
    expect(texto).not.toContain("FreeLibros");
    expect(texto).not.toMatch(/\bE\b/);
    expect(read.lines.find((line) => line.text.startsWith("1. Establecer"))?.text).not.toContain("|");
  });
});

describe("a estrutura de uma página de exercícios", () => {
  const proposal = buildProposal([exercicio()], profile);
  const group = proposal.items.find((item) => item.kind === "EXERCISE_GROUP");
  const questions = proposal.items.filter((item) => item.kind === "QUESTION");

  it("o capítulo e o bloco: Ejercicio 19, filho do capítulo", () => {
    const chapter = proposal.items.find((item) => item.kind === "CHAPTER");
    expect(chapter).toMatchObject({ number: "V", title: "Relaciones de igualdad y desigualdad" });
    expect(group).toMatchObject({ number: "19", originalLabel: "Ejercicio 19", title: "Ejercicio 19", parentKey: chapter?.key });
  });

  it("cada item é uma questão com o número do item, filha do bloco", () => {
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5"]);
    expect(questions.every((item) => item.parentKey === group?.key)).toBe(true);
    expect(questions.map((item) => item.originalLabel)).toEqual(["1.", "2.", "3.", "4.", "5."]);
  });

  it("a resposta fica no item: a linha da resposta que dá a volta entra, o lixo não", () => {
    const dois = questions[1]!;
    expect(dois.text).toContain("R. Que el conjunto que");
    expect(dois.text).toContain("representa m es coordinable");
    expect(dois.metadata["answerMark"]).toBe("R.");
    expect(questions.map((item) => item.text).join(" ")).not.toMatch(/\bE\b/);
  });

  it("o item de número perdido, no recuo do texto, vira o seguinte da sequência", () => {
    const quatro = questions[3]!;
    expect(quatro.text).toContain("Reparto x lápices");
    expect(quatro.text).toContain("R.x<n");
    expect(quatro.evidence.join(" ")).toContain("pela sequência");
    expect(quatro.confidence).toBeLessThan(questions[0]!.confidence);
  });

  it("as regiões cobrem o item sem a faixa lateral", () => {
    for (const item of questions) {
      expect(item.regions).toHaveLength(1);
      const { x, width } = item.regions[0]!.box;
      expect(x + width).toBeLessThan(0.92);
    }
  });
});

describe("o bloco que continua na página seguinte", () => {
  it("a página que abre com o item seguinte continua o bloco; a de teoria o fecha", () => {
    const seguinte = page(53, [
      span("52 BALDOR ARITMÉTICA", 69, 78, 25),
      span("6. Con los x pesos que tengo puedo comprar una entrada para el cine.", 144, 187),
      span("R. x = 20", 183, 221),
      span("SIGNOS DE LA DESIGUALDAD", 127, 587),
      span("Sabemos que cada número natural se representa de modo gráfico por un segmento que", 161, 659),
    ]);
    const proposal = buildProposal([exercicio(), seguinte], profile);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(questions[5]!.regions.map((region) => region.pageNumber)).toEqual([53]);
    expect(proposal.items.filter((item) => item.kind === "EXERCISE_GROUP")).toHaveLength(1);
    const section = proposal.items.find((item) => item.kind === "SECTION");
    expect(section?.title).toBe("Signos de la desigualdad");
    expect(questions[5]!.text).not.toContain("Sabemos");
  });
});

describe("a instrução comum do bloco", () => {
  const instrucao = page(130, [
    span("CAPÍTULO XIII Operaciones indicadas de división 129", 125, 84, 24),
    span("Efectuar:", 142, 1188),
    span("1. (15+20) ÷ 5", 154, 1224),
    span("R. 7", 480, 1224),
    span("2. (30-24) ÷ 6", 154, 1258),
    span("R. 1", 480, 1258),
    span("3. (9+7-2+4) ÷ 9", 154, 1291),
    span("R. 2", 480, 1291),
  ]);
  const proposal = buildProposal([instrucao], profile);

  it("fica no bloco e em cada questão, em metadata", () => {
    const group = proposal.items.find((item) => item.kind === "EXERCISE_GROUP");
    expect(group?.metadata["instruction"]).toBe("Efectuar:");
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions).toHaveLength(3);
    expect(questions.every((item) => item.metadata["instruction"] === "Efectuar:")).toBe(true);
  });

  it("o bloco abre no item 1 com resposta logo abaixo, mesmo sem a aba", () => {
    expect(proposal.items.find((item) => item.kind === "EXERCISE_GROUP")?.evidence.join(" ")).toContain("a aba não foi lida");
  });

  it("a conta com ÷ e × vai à visão: o OCR troca os sinais sem avisar", () => {
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions.every((item) => item.needsMath)).toBe(true);
  });

  it("a lista numerada de teoria, sem resposta nem item 2, não abre bloco", () => {
    const teoria = page(20, [
      span("CAPÍTULO II Teoria", 125, 84, 24),
      span("1. Los números naturales se representan de modo gráfico por un segmento.", 154, 300),
      span("Este es el texto que continúa la teoría del capítulo con más palabras.", 154, 340),
    ]);
    expect(buildProposal([teoria], profile).items.filter((item) => item.kind === "EXERCISE_GROUP")).toHaveLength(0);
  });
});

describe("a grade: dois itens na mesma linha", () => {
  it("os itens emendados depois da resposta viram itens, na coluna certa", () => {
    const grade = page(60, [
      span("CAPÍTULO IV Tanto por ciento", 130, 100, 24),
      span("Ejercicio", 1169, 355, 31),
      span("Decir, por simple inspección, ¿qué % de", 149, 220),
      span("1. 8 es 4?", 161, 258),
      span("R. 50%", 348, 258),
      span("11. 9 es 3?", 474, 258),
      span("R. 33%", 674, 258),
      span("2. 6 es 3?", 161, 323),
      span("R. 50%", 348, 323),
      span("12. 40 es 32?", 474, 323),
      span("R.80% — 22 600 es 100?", 674, 323),
    ]);
    const questions = buildProposal([grade], profile).items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "11", "12", "22"]);
    expect(questions.find((item) => item.number === "22")?.text).toContain("600 es 100");
    expect(questions.find((item) => item.number === "12")?.text).not.toContain("600");
    expect(questions.every((item) => item.metadata["instruction"] === "Decir, por simple inspección, ¿qué % de")).toBe(true);
  });
});

describe("a marca de resposta", () => {
  it("acha o R. e a forma colada ao resultado", () => {
    const text = "Compro un reproductor. ¿cuánto tenía? R. $800";
    expect(text.slice(findAnswerMark(text)!.end).trim()).toBe("$800");
    expect(findAnswerMark("¿qué % de 8? R1%")).not.toBeNull();
    expect(findAnswerMark("Roberto tiene 5 años")).toBeNull();
  });
});

describe("a heurística de matemática (needsMath)", () => {
  it("fração empilhada, barra lida como símbolo, expoente e expressão numérica ligam", () => {
    expect(mathSignals("1. Compro un reproductor con los 5 de mi dinero", 2)).not.toEqual([]);
    expect(mathSignals("3. Después de vender los : de un rollo de alambre", 0).join(" ")).toContain("fração");
    // Os padrões da p. 300: a fração some e vira pontuação ou letra solta entre o artigo e o "de".
    for (const frase of ["con los : de mi dinero", "queda - del alambre", "los í de un rollo de alambre", "los u del total", "equivalen a los - de los libros", "Doy a mi amigo Juan - de mis cigarros", "de los a de mi dinero"]) {
      expect(mathSignals(`3. Después ${frase} y 30 m`, 0).join(" "), frase).toContain("fração");
    }
    expect(mathSignals("1. Hallar el cubo de 3 sabiendo que 2?=8", 0).join(" ")).toContain("expoente");
    expect(mathSignals("1. 23,456 mm* R. 23 cm* 456 mm*", 0).join(" ")).toContain("expoente");
    expect(mathSignals("9. 6+8-2-3x3+4 R. 5", 0).join(" ")).toContain("expressão numérica");
    expect(mathSignals("1. 200es2? R1%", 0).join(" ")).toContain("colados");
  });

  it("prosa, variável solta e relação não ligam", () => {
    expect(mathSignals("5. ¿Por qué cierto número de lápices es igual a cierto número de naranjas? R. Porque ambos conjuntos son coordinables.", 0)).toEqual([]);
    expect(mathSignals("8. Reparto x lápices entre los n alumnos. ¿Qué podrás escribir? R.x<n", 0)).toEqual([]);
    expect(mathSignals("2. Los hijos de Pedro y los de Juan viven en la ciudad de los Andes", 0)).toEqual([]);
    expect(mathSignals("14. Yo no tengo 34 años. Si mi edad es x años, ¿qué se puede escribir? R.x<34 0 x>34", 0)).toEqual([]);
  });
});

/** Um item da proposta, no estado em que a aprovação o recebe. */
function scanItems(items: ReturnType<typeof buildProposal>["items"]): ScanItem[] {
  return items.map((item, index) => ({
    ...item,
    id: `i${index}`,
    sortOrder: index,
    reviewState: "APPROVED" as const,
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

describe("a aprovação: instrução na frente e resposta na Resposta", () => {
  const proposal = buildProposal([exercicio()], profile);
  const items = scanItems(proposal.items);
  const plan = planApproval({
    items,
    profile: { id: profile.id, version: profile.version, defaultQuestionType: profile.settings.defaultQuestionType },
    destinationId: null,
    includeSuggested: false,
    existingNodes: [],
    existingAnchors: [],
  });

  it("cria o bloco como grupo e cada item como questão, com o rótulo do item", () => {
    const nodes = plan.steps.flatMap((step) => (step.type === "createNode" ? [step] : []));
    expect(nodes.filter((step) => step.kind === "QUESTION_GROUP").map((step) => [step.originalLabel, step.title])).toEqual([["19", "Ejercicio 19"]]);
    expect(nodes.filter((step) => step.kind === "QUESTION").map((step) => step.originalLabel)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("o enunciado perde o R. e a resposta vai para um passo setAnswer da mesma questão", () => {
    const cinco = plan.steps.find((step) => step.type === "createNode" && step.originalLabel === "5");
    const resposta = plan.steps.find((step) => step.type === "setAnswer" && cinco?.type === "createNode" && step.target.type === "planned" && step.target.ref === cinco.ref);
    expect(cinco?.type === "createNode" ? cinco.question?.statementLatex : "").not.toContain("R.");
    expect(cinco?.type === "createNode" ? cinco.question?.statementLatex : "").toContain("Explique cuándo");
    expect(resposta?.type === "setAnswer" ? resposta.answerLatex : "").toContain("Cuando el conjunto es coordinable");
    expect(plan.steps.filter((step) => step.type === "setAnswer")).toHaveLength(5);
  });

  it("a instrução do bloco é copiada para o começo do enunciado de cada questão", () => {
    const instrucao = scanItems(buildProposal([page(130, [
      span("CAPÍTULO XIII Operaciones", 125, 84, 24),
      span("Efectuar:", 142, 1188),
      span("1. (15+20) ÷ 5", 154, 1224),
      span("R. 7", 480, 1224),
      span("2. (30-24) ÷ 6", 154, 1258),
      span("R. 1", 480, 1258),
    ])], profile).items);
    const feito = planApproval({
      items: instrucao,
      profile: { id: profile.id, version: profile.version, defaultQuestionType: "DISCURSIVE" },
      destinationId: null,
      includeSuggested: false,
      existingNodes: [],
      existingAnchors: [],
    });
    const statements = feito.steps.flatMap((step) => (step.type === "createNode" && step.kind === "QUESTION" ? [step.question?.statementLatex ?? ""] : []));
    expect(statements).toHaveLength(2);
    expect(statements.every((text) => text.startsWith("Efectuar:"))).toBe(true);
    expect(statements[1]).toContain("30-24");
  });

  it("um perfil sem a marca não muda: o enunciado fica como veio", () => {
    const base = items.find((item) => item.kind === "QUESTION")!;
    const latex = questionLatex({ ...base, metadata: {} }, [], false);
    expect(withBookParts({ ...base, metadata: {} }, latex)).toEqual({ latex, answerLatex: "", flag: null, emptyStatement: false });
  });
});

describe("a separação do R. no LaTeX do reconhecimento", () => {
  it("separa o enunciado da resposta, também com o R. em negrito ou dentro de $", () => {
    expect(splitBookAnswer("Compro $\\frac{3}{8}$ de mi dinero. R. $800$")).toEqual({ statement: "Compro $\\frac{3}{8}$ de mi dinero.", answer: "$800$" });
    expect(splitBookAnswer("¿Cuánto tenía? \\textbf{R.} $\\frac{7}{9}$")?.answer).toBe("$\\frac{7}{9}$");
    expect(splitBookAnswer("¿Cuánto? $\\textbf{R.}$ 12 km")).toEqual({ statement: "¿Cuánto?", answer: "12 km" });
  });

  it("o R. dentro da fórmula não corta a fórmula, e sem marca devolve null", () => {
    expect(splitBookAnswer("Sea $x = R.$ el radio")).toBeNull();
    expect(splitBookAnswer("Hallar el valor de 3 + 4")).toBeNull();
  });
});

/**
 * A medição contra o PDF OCR de verdade: `BALDOR_OCR_PDF` aponta para ele (as páginas 40 a 99 do
 * livro, por exemplo). Fora da máquina de quem o gerou, o teste é pulado.
 */
const OCR_PDF = process.env["BALDOR_OCR_PDF"] ?? "";
describe.skipIf(OCR_PDF === "" || !existsSync(OCR_PDF))("a Aritmética de Baldor OCR, contra o PDF real", () => {
  it("acha o Ejercicio da p. 52 com os 21 itens, em ordem, e os três blocos da p. 48", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(OCR_PDF)));
    const pages: PageModel[] = [];
    try {
      for (let n = 40; n <= Math.min(99, pdf.pageCount); n++) {
        // Como a varredura faz: a página do OCR, mais os gráficos de cor da página renderizada.
        const raw = await pdf.readPage(n);
        const colors = profile.pixelGraphics!;
        const pixels = await pdf.readPixels!(n, colors.dpi);
        pages.push(buildLines({ ...raw, graphics: [...raw.graphics, ...colors.analyze(pixels, raw)] }));
      }
    } finally {
      await pdf.close();
    }
    const proposal = buildProposal(pages, profile);
    const groups = proposal.items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups.filter((item) => item.pageNumber === 48)).toHaveLength(3);
    // Pela cor: as 33 abas das pp. 40–99, contadas em ordem, sem buraco (a contagem à mão deu 33, e
    // o Ejercicio 19 do livro é o 10º desta varredura, que começa no 10).
    expect(groups.map((item) => Number(item.number))).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));

    const g52 = groups.find((item) => item.pageNumber === 52)!;
    const items = proposal.items.filter((item) => item.parentKey === g52.key);
    expect(items.map((item) => Number(item.number))).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    expect(items.filter((item) => item.metadata["answerMark"]).length).toBeGreaterThanOrEqual(17);
    // O bloco do item 17 em diante está na página seguinte.
    expect(items.find((item) => item.number === "17")?.regions[0]?.pageNumber).toBe(53);
    // O capítulo, pela sequência e pelo cabeçalho.
    expect(proposal.items.filter((item) => item.kind === "CHAPTER").map((item) => item.number)).toEqual(["III", "IV", "V", "VI", "VII", "VIII", "IX", "X"]);
    expect(proposal.items.every((item) => item.regions.length > 0)).toBe(true);
  });
});
