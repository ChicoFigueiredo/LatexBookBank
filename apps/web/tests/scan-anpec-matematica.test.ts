import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decodeAnpecText } from "@modules/scan/domain/profiles/estatistica-anpec-symbols";
import { withoutItemMark } from "@modules/scan/domain/profiles/anpec-marcadores";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-anpec-matematica-5ed-v1` e `-respostas-v1`: o livro *Questões ANPEC: Matemática* (5ª ed., Calibre 2685, 334 páginas) tem a
 * diagramação da 5ª ed. de Estatística, mas o PDF vem com o nome das fontes embaralhado (o negrito dos títulos não é "Tahoma-Bold")
 * e a fórmula de cada item vem numa imagem empilhada sobre a do item vizinho. O fixture (`matematica-anpec-5ed.json`) traz as
 * pp. 28 (abertura do Cap. 1), 280, 297 e 298 (a Questão 7 de 2012, com o item "(4)" depois de uma conta em imagem), 62 e 64 (abertura do Cap. 3 e a Prova de 2006), 68 (a Questão 3 com três fórmulas empilhadas),
 * 72 (a questão numérica 12), 328 e 329 (o Cap. 8) e 330 (o Gabarito), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-matematica-5ed-v1")!;
const answers = captureProfile("book-anpec-matematica-5ed-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/matematica-anpec-5ed.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (profile = book, only: readonly number[]): PageModel[] =>
  fixture["prova"]!.filter((raw) => only.includes(raw.pageNumber)).map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const linear = buildProposal(pagesOf(book, [62, 64, 68, 72]), book).items;
const series = buildProposal(pagesOf(book, [280, 297, 298]), book).items;
const finance = buildProposal(pagesOf(book, [328, 329, 330]), book).items;
const itemsOf = (key: string) => linear.filter((item) => item.kind === "ITEM" && item.parentKey === key);

describe("os perfis da Matemática", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(book.label).toBe("Questões ANPEC: Matemática (5ª ed.)");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });

  it("o perfil da Estatística 5ª ed. segue com o nome de fonte dele (Tahoma-Bold): o PDF da Matemática não casa com ele", () => {
    const estatistica = captureProfile("book-anpec-estatistica-5ed-v1")!;
    const unrelated = buildProposal(pagesOf(estatistica, [62, 64, 68]), estatistica).items;
    expect(unrelated.some((item) => item.kind === "QUESTION")).toBe(false);
    expect(linear.some((item) => item.kind === "QUESTION")).toBe(true);
  });
});

describe("a estrutura, com a fonte do título embaralhada", () => {
  it("o capítulo abre numa linha só (número e título) e a revisão de conceitos vem depois", () => {
    const chapter = linear.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:3");
    expect(chapter.title).toBe("Álgebra Linear");
    expect(linear.some((item) => item.key === "SECTION:CHAPTER:3:revisao")).toBe(true);
  });

  it("a prova do ano é o grupo ano.capítulo e cada Questão N tem a chave ano.questão", () => {
    expect(linear.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(["GROUP:2006.3", "GROUP:2007.3"]);
    expect(linear.filter((item) => item.kind === "QUESTION").map((item) => item.key)).toEqual(["QUESTION:2006.1", "QUESTION:2006.3", "QUESTION:2006.9", "QUESTION:2006.12", "QUESTION:2007.1"]);
  });

  it("o Cap. 8 (sem revisão de conceitos) abre pela prova, e o Gabarito não entra", () => {
    expect(finance.find((item) => item.kind === "CHAPTER")!.title).toBe("Matemática Financeira");
    expect(finance.filter((item) => item.kind === "QUESTION").map((item) => item.key)).toEqual(["QUESTION:2013.6", "QUESTION:2014.4"]);
    expect(finance.some((item) => /Gabarito/.test(item.title ?? "") || /^Questões\s+1\s+2/.test(item.text))).toBe(false);
  });
});

describe("os itens (0) a (4) são subquestões a) a e), nunca texto do enunciado do pai", () => {
  it("cada questão de itens tem as cinco letras na ordem", () => {
    for (const key of ["QUESTION:2006.1", "QUESTION:2006.9", "QUESTION:2013.6", "QUESTION:2014.4"]) {
      const parts = [...linear, ...finance].filter((item) => item.kind === "ITEM" && item.parentKey === key);
      expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    }
  });

  it("a fórmula de cada item, empilhada sobre a do vizinho, não une os itens: os cinco aparecem, e só os de conta vão à visão", () => {
    const parts = itemsOf("QUESTION:2006.3");
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    expect(parts.map((item) => item.needsMath)).toEqual([true, true, true, false, true]);
    expect(parts[0]!.text).toMatch(/^a\) Seja xt = 0,5xt–1 \+ 3, x0= 0/);
    expect(parts[1]!.text).toMatch(/^b\) Seja xt = 0,5xt–1 \+ 3, x0= 2/);
  });

  it("o enunciado da questão leva só o texto antes do primeiro item; cada item com conta em imagem é lido no recorte dele", () => {
    const question = linear.find((item) => item.key === "QUESTION:2006.3")!;
    expect(question.text.trim()).toBe("Avalie as opções:");
    expect(question.metadata["itemsApart"]).toBe(1);
    expect(question.metadata["visionIsSource"]).toBe(1);
    expect(question.metadata["numberless"]).toBe(1);
    const parts = itemsOf("QUESTION:2006.3");
    expect(parts.filter((item) => item.needsMath).every((item) => item.metadata["readApart"] === 1)).toBe(true);
    // O recorte do item "a" fica abaixo do enunciado, sem tocar o item "b".
    const [a, b] = [parts[0]!.regions[0]!.box, parts[1]!.regions[0]!.box];
    expect(a.y).toBeGreaterThan(question.regions[0]!.box.y + question.regions[0]!.box.height - 0.01);
    expect(a.y + a.height).toBeLessThanOrEqual(b.y + 0.005);
  });

  it("o item só de texto fica na camada, sem visão; só o que tem conta em imagem vai", () => {
    expect(itemsOf("QUESTION:2006.9").map((item) => item.needsMath)).toEqual([false, false, true, false, false]);
  });
});

describe("o marcador que a visão põe na frente do item", () => {
  it("sai o círculo, a letra e o número; a conta lida dentro do marcador continua aberta", () => {
    expect(withoutItemMark("$\\circ$ Os autovalores de $A$ são $1$.")).toBe("Os autovalores de $A$ são $1$.");
    expect(withoutItemMark("\\textcircled{2} Seja $x$.")).toBe("Seja $x$.");
    expect(withoutItemMark("② Seja $x$.")).toBe("Seja $x$.");
    expect(withoutItemMark("a) A taxa é $10\\%$.")).toBe("A taxa é $10\\%$.");
    expect(withoutItemMark("(3) A taxa é 5.")).toBe("A taxa é 5.");
    expect(withoutItemMark("$\\odot \\int_0^1 x\\,dx = \\tfrac12$.")).toBe("$\\int_0^1 x\\,dx = \\tfrac12$.");
    expect(withoutItemMark("$a) \\int_0^1 x\\,dx$")).toBe("$\\int_0^1 x\\,dx$");
  });

  it("o texto sem marcador não muda", () => {
    expect(withoutItemMark("Seja $A$ uma matriz.")).toBe("Seja $A$ uma matriz.");
    expect(withoutItemMark("(a+b)^2 = a^2 + 2ab + b^2")).toBe("(a+b)^2 = a^2 + 2ab + b^2");
  });
});

describe("o texto que segue a conta em imagem na linha do marcador", () => {
  it("a linha da camada que vem depois da conta, um fio acima do marcador \"(4)\", é do item (4) e não do (3)", () => {
    const parts = series.filter((item) => item.kind === "ITEM" && item.parentKey === "QUESTION:2012.7");
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    const [d, e] = [parts[3]!, parts[4]!];
    expect(d.text).not.toMatch(/uma série convergente/);
    expect(e.text).toMatch(/^e\) Seja[\s\S]*uma série convergente e φ/);
    expect(e.needsMath).toBe(true);
    // O recorte de cada um não invade o do vizinho.
    expect(d.regions[0]!.box.y + d.regions[0]!.box.height).toBeLessThanOrEqual(e.regions[0]!.box.y + 0.005);
  });
});

describe("a questão numérica", () => {
  it("não tem subquestões", () => {
    const numeric = linear.find((item) => item.key === "QUESTION:2006.12")!;
    expect(numeric.needsMath).toBe(true);
    expect(itemsOf("QUESTION:2006.12")).toEqual([]);
  });
});

describe("as resoluções", () => {
  it("cada resolução é uma resposta do grupo ano.capítulo; o \"(0) Verdadeiro.\" vira o \"a)\"", () => {
    const proposal = buildProposal(pagesOf(answers, [62, 64, 68, 72]), answers).items;
    expect(proposal.map((item) => item.key)).toEqual(["ANSWER:2006.3:1", "ANSWER:2006.3:3", "ANSWER:2006.3:12", "ANSWER:2007.3:1"].filter((key) => proposal.some((item) => item.key === key)));
    const first = proposal.find((item) => item.key === "ANSWER:2006.3:1")!;
    expect(first.text).toMatch(/^a\) Verdadeiro\./);
    expect(first.text).toMatch(/\n\nb\) Verdadeiro\./);
  });

  it("a resolução que remete a outro capítulo guarda a frase, e só o item resolvido ali leva a letra", () => {
    const proposal = buildProposal(pagesOf(answers, [62, 64, 68]), answers).items;
    const third = proposal.find((item) => item.key === "ANSWER:2006.3:3")!;
    expect(third.text).toMatch(/^Os itens \(0\), \(1\) e \(2\) estão resolvidos/);
    expect(third.text).toMatch(/\n\nd\) Falso\./);
  });
});

describe("o florim da fonte do livro", () => {
  it("o \"ƒ\" (U+0192) que a fonte usa para o f de função vira \"f\", que o pdflatex conhece", () => {
    expect(decodeAnpecText("Tahoma", "Toda função ƒ: R → R")).toBe("Toda função f: R → R");
  });
});
