import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decodeEcoText } from "@modules/scan/domain/profiles/book-anpec-economia-brasileira-v1";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-anpec-economia-brasileira-v1` e `book-anpec-economia-brasileira-respostas-v1`: *Questões ANPEC: Economia Brasileira* (1ª ed., 2014, Elsevier), PDF
 * que o Calibre converteu do ePub (marca d'água do conversor na camada). O fixture (`anpec-economia-brasileira.json`) traz as pp. 37 a 40 (abertura do Capítulo 1
 * e as questões 1, 3 e 2 de 2005), 58 a 60 (o "Resolução:" emendado ao item (4) e a discursiva de 2012), 315 a 317 (a abertura do Capítulo 8 e a seção 8.1),
 * 334 e 335 (as "Questões Discursivas" do 8.1, com a resolução compartilhada) e 369 e 370 (a seção 8.4, de título em duas linhas) e 222, 238 a 240 (a Questão 11 de 2010, do Capítulo 6, cuja resolução tem aspas e datas), e 85, 88 a 90 (a abertura do Capítulo 3 e o "n" com o "o" sobrescrito de "Instrução nº 70"), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-economia-brasileira-v1")!;
const answers = captureProfile("book-anpec-economia-brasileira-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/anpec-economia-brasileira.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (only: readonly number[]): PageModel[] => fixture["prova"]!.filter((raw) => only.includes(raw.pageNumber)).map((raw) => buildLinesWith(book.decodeSpanText)(raw));
const keys = (items: readonly { kind: string; key: string }[], kind: string) => items.filter((item) => item.kind === kind).map((item) => item.key);

describe("os perfis do livro de Economia Brasileira", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("a camada do conversor", () => {
  it("o fi e o fl que saem como letra de outro alfabeto voltam, com o espaço que a Myriad põe depois deles", () => {
    expect(decodeEcoText("AAAAAB+MinionPro-Regular", "a ټnanças e a inٽação")).toBe("a financas e a inflação".replace("financas", "finanças"));
    expect(decodeEcoText("AAAAAA+MyriadPro-Regular", "intensi͆ cada, in͇ ação")).toBe("intensificada, inflação");
    expect(decodeEcoText("AAAAAB+MinionPro-Regular", "sem ligatura")).toBeNull();
  });

  it("a marca d'água não entra em nenhum texto, e a ligatura no fim do trecho cola no resto da palavra", () => {
    const items = buildProposal(pagesOf([315, 316, 317]), book).items;
    const all = items.map((item) => item.text).join("\n");
    expect(all).not.toMatch(/ebook|converter|\*\*\*/i);
    expect(all).toMatch(/o final da de 1940/);
    expect(all).not.toMatch(/fi nal|fi nan|fl a/);
  });
});

describe("a estrutura", () => {
  const first = buildProposal(pagesOf([37, 38, 39, 40, 58, 59, 60]), book).items;

  it("o capítulo abre em duas linhas, o número e o título", () => {
    const chapter = first.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("A Primeira República");
    expect(keys(first, "EXERCISE_GROUP")).toEqual(["GROUP:2005.1", "GROUP:2012.1D"]);
  });

  it("os itens (0) a (4) são as subquestões a) a e), e a resolução não entra no enunciado", () => {
    expect(keys(first, "QUESTION")).toEqual(["QUESTION:2005.1", "QUESTION:2005.3", "QUESTION:2005.2", "QUESTION:2012D.1"]);
    expect(keys(first, "ITEM").filter((key) => key.startsWith("QUESTION:2005.1."))).toEqual(["QUESTION:2005.1.a", "QUESTION:2005.1.b", "QUESTION:2005.1.c", "QUESTION:2005.1.d", "QUESTION:2005.1.e"]);
    expect(first.find((item) => item.key === "QUESTION:2005.1.a")!.text).toBe("a) Inelasticidade-preço da demanda pelo café.");
    expect(first.some((item) => item.kind === "NOTE")).toBe(false);
    expect(first.find((item) => item.key === "QUESTION:2005.1")!.text).not.toMatch(/Resolu[çc][ãa]o/);
  });

  it("o 'Resolução:' que o conversor emendou ao item (4) volta a abrir a resolução, e o item fica inteiro", () => {
    const itemE = first.find((item) => item.key === "QUESTION:2005.2.e")!;
    expect(itemE.text).toBe("e) O governo contraiu gastos correntes, mas estimulou o investimento público.");
  });

  it("a questão discursiva não tem subquestões, e o grupo dela leva o sufixo D", () => {
    const discursive = first.find((item) => item.key === "QUESTION:2012D.1")!;
    expect(discursive.text).toMatch(/^Diversos autores utilizam/);
    expect(first.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2012D.1"))).toHaveLength(0);
    expect(first.find((item) => item.kind === "SECTION")!.title).toBe("Questões Discursivas");
  });
});

describe("o Capítulo 8 e as suas seções", () => {
  const items = buildProposal(pagesOf([315, 316, 317, 334, 335, 369, 370]), book).items;
  it("as seções 8.1 e 8.4 abrem com o número e o título (de uma ou duas linhas), e a prova fica dentro da seção", () => {
    const sections = items.filter((item) => item.kind === "SECTION");
    expect(sections.map((item) => [item.number, item.title])).toEqual([
      ["8.1", "O papel do Estado e as instituições públicas"],
      ["D", "Questões Discursivas"],
      ["8.4", "Relações com a economia internacional: integração (abertura comercial e financeira), política industrial e dívida externa"],
    ]);
    const object = items.find((item) => item.key === "GROUP:2005.8");
    expect(object?.parentKey).toBe("SECTION:CHAPTER:8:8.1");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP" && item.originalLabel === "2005.8D")?.parentKey).toBe("SECTION:CHAPTER:8:D");
  });

  it("a questão de 2005 da seção 8.4 e a discursiva do 8.1 têm o mesmo número de ano e chaves diferentes", () => {
    expect(keys(items, "QUESTION")).toEqual(expect.arrayContaining(["QUESTION:2005.15", "QUESTION:2005D.3", "QUESTION:2005.13"]));
  });
});

describe("as resoluções", () => {
  const pages = pagesOf([37, 38, 39, 40, 58, 59, 60]);
  const built = answers.buildItems!(pages);
  it("cada Resolução vira uma resposta com o grupo, o número e o campo 'solution'", () => {
    expect(built.map((item) => item.key)).toEqual(["ANSWER:2005.1:1", "ANSWER:2005.1:3", "ANSWER:2005.1:2", "ANSWER:2012.1D:1"]);
    expect(built.every((item) => item.metadata["answerField"] === "solution")).toBe(true);
    expect(built[0]!.text).toMatch(/^a\) Verdadeiro\./);
    // O LaTeX (o que a aprovação reparte pelas subquestões) também abre pela letra, com cada item em parágrafo próprio.
    expect(built[0]!.latex).toMatch(/^a\) Verdadeiro\./);
    expect(built[0]!.latex).toMatch(/\n\nb\) Falso\./);
    expect(built[0]!.latex).not.toMatch(/\$\(/);
    expect(built[2]!.text).toMatch(/^a\) Falso\./);
  });

  it("o grupo da discursiva se distingue da objetiva do mesmo ano e capítulo na aprovação", () => {
    expect(groupKeyOf("2005.7")).toBe("2005.7");
    expect(groupKeyOf("2005.7D")).toBe("2005.7D");
    expect(groupKeyOf(String(built[3]!.metadata["answerGroup"]))).toBe("2012.1D");
  });
});

describe("o ordinal sobrescrito", () => {
  it("'Instrução no 70' fica com o º no lugar do 'o' pequeno e não vai à visão", () => {
    const items = buildProposal(pagesOf([85, 88, 89, 90]), book).items;
    expect(items.find((item) => item.kind === "QUESTION" && /Sumoc, de 9 de outubro de 1953/.test(item.text))!.text).toMatch(/Instrução nº 70 da Sumoc/);
    expect(items.filter((item) => item.needsMath).map((item) => item.text.slice(0, 90))).toEqual([]);
  });
});

describe("o número solto fora do modo matemático", () => {
  it("'$1929.$' volta a ser texto, e a conta de verdade fica como está", async () => {
    const { yearsOutOfMath } = await import("@modules/scan/domain/profiles/book-anpec-economia-brasileira-v1");
    expect(yearsOutOfMath("crise mundial deflagrada em $1929.$")).toBe("crise mundial deflagrada em 1929.");
    expect(yearsOutOfMath("entre $1977-1978.$ e $1995$ ($x^2$)")).toBe("entre 1977-1978. e 1995 ($x^2$)");
    expect(yearsOutOfMath("$(0)$ Verdadeiro. $(4)$ Falso.")).toBe("(0) Verdadeiro. (4) Falso.");
  });
});

describe("a resolução em prosa", () => {
  it("a resolução com aspas e datas, que a geometria toma por conta, fica com o texto da camada, sem visão", () => {
    const [answer] = answers.buildItems!(pagesOf([222, 238, 239, 240])).filter((item) => item.key === "ANSWER:2010.6:11");
    expect(answer).toBeDefined();
    expect(answer!.needsMath).toBe(false);
    expect(answer!.text).toMatch(/^a\) Falso\./);
    expect(answer!.text).toMatch(/política do feijão com arroz/);
  });
});
