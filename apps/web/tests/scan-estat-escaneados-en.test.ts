import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { MADDALA_MARKS, marginMarkGraphics } from "@modules/scan/domain/margin-marks";
import { leadsWithJunkNumber } from "@modules/scan/domain/profiles/book-hill-econometrics-v1";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { hillAnswersToBlocks } from "@modules/scan/domain/profiles/book-hill-respostas-v1";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os livros de Estatística/Econometria só imagem da biblioteca ANPEC: Maddala, Pindyck e Rubinfeld (trecho, folhas separadas) e
 * Hill, Griffiths e Lim. Os fixtures são trechos reais da camada do OCR do app: a abertura do capítulo 10 e o bloco "Exercises"
 * do capítulo 3 do Maddala; o capítulo 14 e os blocos "EXERCISES" dos capítulos 13 e 14 do Pindyck.
 */
const fx = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-escaneados-en.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (set: string, profileId: string) => buildProposal(fx[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("Maddala, Introduction to Econometrics", () => {
  it("o capítulo vem do número em corpo grande e o título logo abaixo", () => {
    const [chapter] = itemsOf("maddalaAbertura", "book-maddala-econometrics-v1");
    expect(chapter).toMatchObject({ kind: "CHAPTER", key: "CHAPTER:10" });
    expect(chapter!.text).toContain("Models of Expectations");
  });

  it("o capítulo sem o número na camada vem do N.1 do sumário que abre o capítulo", () => {
    const [chapter] = itemsOf("maddalaCapitulo2", "book-maddala-econometrics-v1");
    expect(chapter).toMatchObject({ kind: "CHAPTER", key: "CHAPTER:2" });
    expect(chapter!.text).toContain("Statistical Background");
  });

  it("o bloco Exercises tem os exercícios numerados em sequência, com a chave capítulo + número", () => {
    const items = itemsOf("maddalaExercicios", "book-maddala-econometrics-v1");
    expect(items[0]).toMatchObject({ kind: "EXERCISE_GROUP", key: "GROUP:0" });
    const numbers = items.filter((item) => item.kind === "EXERCISE").map((item) => item.number);
    expect(numbers.slice(0, 5)).toEqual(["1", "2", "3", "4", "5"]);
    expect(items.find((item) => item.key === "QUESTION:0:2")).toMatchObject({ needsMath: true, originalLabel: "2." });
  });

  it("o exercício com matemática vai à visão com o prompt do livro", () => {
    const item = itemsOf("maddalaExercicios", "book-maddala-econometrics-v1").find((entry) => entry.key === "QUESTION:0:2")!;
    expect(item.metadata["visionPrompt"]).toBe("maddala-item");
    expect(visionPromptFor("maddala-item", "2")).toContain('("2")');
  });
});

describe("Pindyck e Rubinfeld, trecho dos capítulos 13 a 19", () => {
  it("a abertura vem de CHAPTER e o número é a sequência, a partir do 14", () => {
    expect(itemsOf("pindyckCapitulo", "book-pindyck-forecasts-v1")[0]).toMatchObject({ kind: "CHAPTER", key: "CHAPTER:14" });
  });

  it("os exercícios têm o número N.k impresso como chave, e o bloco, o capítulo", () => {
    const items = itemsOf("pindyckExercicios", "book-pindyck-forecasts-v1");
    expect(items.map((item) => item.key)).toEqual(["GROUP:14", "QUESTION:14.1", "QUESTION:14.2", "QUESTION:14.3", "QUESTION:14.4", "QUESTION:14.5", "QUESTION:14.6"]);
    // A prosa fica na camada; o exercício com equação vai à visão.
    expect(items.find((item) => item.key === "QUESTION:14.2")!.needsMath).toBe(false);
    expect(items.find((item) => item.key === "QUESTION:14.4")!.needsMath).toBe(true);
  });

  it("o bloco do capítulo 13 abre numa página sem a abertura do capítulo", () => {
    const items = itemsOf("pindyckInicio", "book-pindyck-forecasts-v1");
    expect(items[0]).toMatchObject({ kind: "EXERCISE_GROUP", key: "GROUP:13" });
    expect(items.filter((item) => item.kind === "EXERCISE").map((item) => item.key)).toEqual(["QUESTION:13.1", "QUESTION:13.2", "QUESTION:13.3"]);
  });
});

describe("Hill, Griffiths e Lim, Principles of Econometrics", () => {
  it("as respostas do Apêndice D viram o grupo do capítulo e o número dentro dele", () => {
    const reading = ["(a) the end of the previous answer", "5.8 (a) Hypotheses are $H_0$", "(b) second part", "5.12 (a) other answer", "C.4 (a) in the appendix", "7.1 nothing to say"].join("\n");
    expect(hillAnswersToBlocks(reading).split("\n")).toEqual([
      "(a) the end of the previous answer",
      "Exercises 5.7",
      "8. (a) Hypotheses are $H_0$",
      "(b) second part",
      "12. (a) other answer",
      "Exercises C.10",
      "4. (a) in the appendix",
      "Exercises 7.6",
      "1. nothing to say",
    ]);
  });

  it("o número que o OCR leu como lixo no começo da linha abre o exercício; o texto de corpo na margem, não", () => {
    expect(leadsWithJunkNumber("*.9* Reconsider the presidential voting data", 54)).toBe(true);
    expect(leadsWithJunkNumber("~!0 The file br.dat contains data on 1080 houses", 48)).toBe(true);
    expect(leadsWithJunkNumber("2.11", 55)).toBe(true);
    expect(leadsWithJunkNumber("The file br.dat contains data", 55)).toBe(false);
    expect(leadsWithJunkNumber("(a) Estimate the model", 55)).toBe(false);
    expect(leadsWithJunkNumber("*.9* Reconsider the presidential voting data", 80)).toBe(false);
    // O número da página na cabeça corrente não abre exercício.
    expect(leadsWithJunkNumber("42 THE SIMPLE LINEAR REGRESSION MODEL", 54, 8)).toBe(false);
    expect(leadsWithJunkNumber("~42 THE SIMPLE LINEAR REGRESSION MODEL", 54, 120)).toBe(true);
  });

  it("o que não é número mal lido não abre exercício: dígito solto, fórmula, ano, rodapé; a página de margem larga aceita o começo em 68", () => {
    // "0 otherwise." fecha uma lista no enunciado do 7.2; "x, as the monthly…" e "2005. Let these…" continuam o 9.13.
    expect(leadsWithJunkNumber("0 otherwise. SATURDAY = 1 if the day is a Saturday", 44, 461)).toBe(false);
    expect(leadsWithJunkNumber("x, as the monthly changes in HOUSE and IR. That is", 74, 349, 95)).toBe(false);
    expect(leadsWithJunkNumber("2005. Let these variables be denoted by HOUSE, and", 74, 334, 95)).toBe(false);
    // O rótulo da parte com o losango que o OCR cola ("(e)#In the Tobit…") e a nota de rodapé no pé da página.
    expect(leadsWithJunkNumber("(e)#In the Tobit model the expected value of the dependent", 60, 449)).toBe(false);
    expect(leadsWithJunkNumber("* One reference you might consider is Lütkepohl, H. (2005)", 36, 800)).toBe(false);
    // O 6.18 da página larga (o corpo começa em 101): o número mal lido abre a linha em x = 68.
    expect(leadsWithJunkNumber("~ 18* Reconsider the production function for rice", 68, 263, 101)).toBe(true);
    expect(leadsWithJunkNumber("~ 18* Reconsider the production function for rice", 68, 263, 78)).toBe(false);
    // O 8.8 abre perto do pé (y = 784) e vale.
    expect(leadsWithJunkNumber("‘8 The file stockton96.dat contains 940 observations", 38, 784)).toBe(true);
  });

  it("os dois perfis estão registrados, e o de exercícios pede o número da margem à visão", () => {
    expect(captureProfile("book-hill-econometrics-v1")).not.toBeNull();
    expect(captureProfile("book-hill-respostas-v1")).not.toBeNull();
    const prompt = visionPromptFor("hill-item:5.8", null)!;
    expect(prompt).toContain("exercise 5.8");
    expect(prompt).toContain("LEFT MARGIN");
    expect(visionPromptFor("hill-resposta", null)).toContain("ANSWERS");
  });
});

describe("o número do exercício na margem, pela tinta da página", () => {
  /** Página de 200 x 300 pontos a 1 pixel por ponto: branca, com retângulos pretos onde o texto é pintado. */
  const page = (boxes: readonly [number, number, number, number][]) => {
    const width = 200;
    const height = 300;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (const [x0, y0, x1, y1] of boxes) {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([40, 40, 40, 255], (y * width + x) * 4);
    }
    return { width, height, data };
  };
  const span = (text: string, x0: number, baseline: number, width = 60) => ({ text, x0, x1: x0 + width, baseline, size: 9, fontName: "F", endsLine: true });
  const raw = (spans: ReturnType<typeof span>[]) => ({ width: 200, height: 300, spans });

  it("acha o número solto na margem quando há uma linha de texto à direita, na mesma altura", () => {
    // "5.8": três pedaços pequenos, a 3 pontos um do outro, e o enunciado começando em x = 95.
    const pixels = page([[50, 100, 54, 107], [58, 105, 60, 107], [64, 100, 68, 107]]);
    const marks = marginMarkGraphics(pixels, raw([span("The file cocaine.dat contains", 95, 106)]));
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ kind: "color-tab" });
    expect(marks[0]!.x0).toBeLessThan(55);
    expect(marks[0]!.y0).toBeGreaterThan(95);
  });

  it("não marca tinta que o texto da camada já cobre (a coluna de uma tabela) nem a que não tem linha à direita", () => {
    const pixels = page([[50, 100, 54, 107], [58, 105, 60, 107], [64, 100, 68, 107], [50, 200, 54, 207], [58, 205, 60, 207], [64, 200, 68, 207]]);
    const covered = marginMarkGraphics(pixels, raw([span("AGE", 48, 106), span("0.0002", 150, 106)]));
    const alone = marginMarkGraphics(pixels, raw([span("far away", 150, 206)]));
    expect(covered).toHaveLength(0);
    expect(alone).toHaveLength(0);
  });

  it("a afinação do Maddala acha o número pequeno de uma casa só, perto do enunciado", () => {
    // "3." em 7 pt: um dígito de 4 x 6 pontos e o ponto, a 12 pontos do começo do enunciado.
    const pixels = page([[84, 100, 88, 106], [89, 105, 90, 106]]);
    const marks = marginMarkGraphics(pixels, raw([span("In the multiple regression equation", 100, 105)]), MADDALA_MARKS);
    expect(marks).toHaveLength(1);
    expect(marks[0]!.x1).toBeLessThan(92);
  });

  it("a primeira letra do enunciado, na faixa da margem, não cola no número (página com o texto mais à esquerda)", () => {
    // "5.13*" em x = 64 a 94 e o "T" de "The file rice.dat" em x = 100 a 112: 5,7 pontos entre o asterisco e a letra, mais que entre os dígitos.
    const pixels = page([[64, 124, 70, 134], [71, 131, 74, 134], [76, 124, 79, 134], [81, 124, 87, 134], [88, 124, 94, 130], [100, 124, 112, 134]]);
    const marks = marginMarkGraphics(pixels, raw([span("The file rice.dat contains", 100, 133, 90)]));
    expect(marks).toHaveLength(1);
    expect(marks[0]!.x0).toBeLessThan(66);
    expect(marks[0]!.x1).toBeLessThan(96);
  });

  it("a letra que começa o texto não estica a marca para dentro da linha (3.6* seguido de \"Consider\")", () => {
    // Número em x = 79 a 101 e o "C" em x = 108 a 112; a camada de texto da linha começa em x = 107,5.
    const pixels = page([[79, 124, 85, 134], [89, 124, 95, 134], [96, 124, 101, 131], [108, 124, 112, 134]]);
    const marks = marginMarkGraphics(pixels, raw([span("Consider the learning curve example", 107.5, 133, 90)]));
    expect(marks).toHaveLength(1);
    expect(marks[0]!.x1).toBeLessThan(104);
  });

  it("um trecho vazio da camada não cobre o número nem diz onde o texto começa (o 6.12*, em cinza claro)", () => {
    // "6.12*" em x = 59 a 85 e o "U" de "Using data" em x = 92 a 101: o OCR deixou trechos vazios em x = 69 e 84, que antes faziam o texto
    // "começar" em 69 e cortavam a marca em "6".
    const pixels = page([[59, 114, 63, 117], [69, 112, 71, 120], [74, 112, 79, 120], [80, 112, 85, 117], [92, 112, 101, 121]]);
    const marks = marginMarkGraphics(pixels, raw([span("", 69, 120, 0), span("'2*", 69, 120, 15), span(" ", 84, 120, 32), span("Using data in the file beer.dat", 92, 120, 120)]));
    expect(marks).toHaveLength(1);
    expect(marks[0]!.x0).toBeLessThan(61);
    expect(marks[0]!.x1).toBeGreaterThan(84);
  });

  it("os pedaços de um número em cinza claro, de alturas diferentes, ainda se juntam (o 9.7)", () => {
    // Um pedaço baixo (y 175,6 a 178,5) e outro 3,5 pontos acima do primeiro, a 5 pontos dele.
    const pixels = page([[39, 176, 41, 179], [45, 173, 50, 175]]);
    const marks = marginMarkGraphics(pixels, raw([span("Using monthly observations on changes", 69, 181, 200)]));
    expect(marks).toHaveLength(1);
  });

  it("o número que o OCR leu como um trecho curto de letras (\"ay\" no lugar de 7.7) não cobre a marca", () => {
    const pixels = page([[97, 120, 103, 130], [104, 128, 106, 130], [107, 121, 112, 130]]);
    const marks = marginMarkGraphics(pixels, raw([span("ay", 97, 129, 15), span("Data on the weekly sales of a major brand", 126, 129, 60)]));
    expect(marks).toHaveLength(1);
  });

  it("o número que o OCR leu sozinho também é marca", () => {
    const marks = marginMarkGraphics(page([]), raw([span("5.8", 55, 106, 14), span("The file cocaine.dat contains", 95, 106)]));
    expect(marks).toHaveLength(1);
  });
});
