import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { answerPagesOf, CHAPTER_TITLES, plainLabel, sectionCanon, MULTIPLE_CHOICE_GROUPS, SECTION_TITLES } from "@modules/scan/domain/profiles/book-toledo-estatistica-v1";
import { canon, TOLEDO_OCR_FIXES } from "@modules/scan/domain/profiles/toledo-ocr";
import { toledoAnswers } from "@modules/scan/domain/profiles/toledo-answers";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * A *Estatística Básica* de Toledo e Ovalle (2ª ed.): PDF escaneado, camada de OCR antiga sem acento. O fixture são páginas reais
 * lidas como o scan as lê (47–49, 70–75, 177–181, 410–412, 418–419); a camada serve à estrutura e todo o texto vem da visão.
 */

const raw = (JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-toledo.json"), "utf8")) as { pages: RawPage[] }).pages;
/** As páginas pedidas, na ordem do livro (os intervalos "13", "47-49" juntam o que o capítulo precisa para abrir). */
const pagesIn = (...ranges: ReadonlyArray<number | readonly [number, number]>): PageModel[] =>
  raw
    .filter((page) => ranges.some((range) => (typeof range === "number" ? page.pageNumber === range : page.pageNumber >= range[0] && page.pageNumber <= range[1])))
    .map((page) => buildLines(page));
const proposal = (id: string, ...ranges: ReadonlyArray<number | readonly [number, number]>) => buildProposal(pagesIn(...ranges), captureProfile(id)!).items;

describe("as correções do OCR: uma lista explícita, cada uma com o seu caso", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["EXERCiCIOS PROPOSTOS", "EXERCICIOS PROPOSTOS"],
    ["EXERCfCIOS RESOLVIDOS", "EXERCICIOS RESOLVIDOS"],
    ["EXERC[CIOS", "EXERCICIOS"],
    ["8.2.11. Exercfoios Complementares", "8.2.11. EXERCICIOS Complementares"],
    ["8.3.4. Exerclcios Complementares", "8.3.4. EXERCICIOS Complementares"],
    ["8.2.9. Exercfcios Propostos", "8.2.9. EXERCICIOS Propostos"],
    ["RESPOST AS DOS EXERCiCIOS PROPOSTOS", "RESPOSTAS DOS EXERCICIOS PROPOSTOS"],
    ["OUTROS EXERC[CIOS COM SOLUC0ES", "OUTROS EXERCICIOS COM SOLUC0ES"],
    ["RESOLU<;AO DOS EXERCfCIOS", "SOLUCAO DOS EXERCICIOS"],
    ["Soluriio:", "Solucao:"],
    ["Solu¢o:", "Solucao:"],
    ["Solu(iio:", "Solucao:"],
    ["Exemplo5:", "Exemplo 5:"],
  ];
  it.each(cases)("%s", (input, expected) => {
    expect(canon(input)).toBe(expected);
  });

  it("cada correção da lista tem o porquê, e o que não está nela não se corrige", () => {
    for (const fix of TOLEDO_OCR_FIXES) expect(fix.why.length).toBeGreaterThan(20);
    expect(canon("A média é sempre menor")).toBe("A media e sempre menor");
    expect(canon("Cálculo da média e da moda")).toBe("Calculo da media e da moda");
  });
});

describe("o título de seção estragado pelo OCR volta ao do sumário só se for parecido", () => {
  it.each([
    ["4.1. INTRODU<;:Ao", "4.1. INTRODUCAO"],
    ["5.2. MEDIDAS DE DISPERSAO ABSOLUT A", "5.2. MEDIDAS DE DISPERSAO ABSOLUTA"],
    ["2.2. R OL", "2.2. ROL"],
  ])("%s", (input, expected) => expect(sectionCanon(input)).toBe(expected));

  it("o texto corrido e o título que não é o do sumário ficam como estão", () => {
    expect(sectionCanon("2.5. Considere a seguinte distribuicao de freqüências")).toBe("2.5. Considere a seguinte distribuicao de frequencias");
    expect(sectionCanon("4.2. Calcule a média")).toBe("4.2. Calcule a media");
    expect(sectionCanon("9.1. INTRODUCAO")).toBe("9.1. INTRODUCAO");
  });
});

describe("o rótulo dos exercícios de numeração simples, com os defeitos do OCR", () => {
  const sentence = "0 indice abaixo foi calculado com base movel";
  it("o número que continua a lista, com ou sem ponto, e o espaço no meio do número", () => {
    expect(plainLabel(`7. ${sentence}`, 6, false, false)).toEqual({ n: 7, blind: false });
    expect(plainLabel(`22 Dados abaixo foram calculados com base`, 20, false, false)).toEqual({ n: 22, blind: false });
    expect(plainLabel(`3 8. ${sentence}`, 37, false, false)).toEqual({ n: 38, blind: false });
    expect(plainLabel(`I. ${sentence}`, 0, true, false)).toEqual({ n: 1, blind: false });
  });
  it("o número fora da ordem só vale nas listas dos capítulos 7 e 8 (margem), e a leitura é a da ordem, para revisão", () => {
    expect(plainLabel(`51. ${sentence}`, 56, false, true)).toEqual({ n: 57, blind: true });
    expect(plainLabel(`51. ${sentence}`, 56, false, false)).toBeNull();
  });
  it("a linha de uma tabela numerada não é exercício", () => {
    expect(plainLabel("10. Sergipe 471.163,3", 9, false, true)).toBeNull();
    expect(plainLabel("12 Sao Paulo 15.708.088", 11, false, true)).toBeNull();
  });
});

describe("os títulos do livro", () => {
  it("o sumário tem os 8 capítulos e as seções com acento", () => {
    expect(Object.keys(CHAPTER_TITLES)).toHaveLength(8);
    expect(SECTION_TITLES["4.6"]).toBe("Quartis – Decis – Percentis (ou Centis)");
    expect(SECTION_TITLES["8.3"]).toBe("Análise de Regressão");
  });
});

describe("Toledo: a estrutura pela camada de OCR", () => {
  const items = proposal("book-toledo-estatistica-v1", 13, [47, 49]);
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo abre na seção N.1 (o título do capítulo é imagem) e leva o título do sumário", () => {
    const chapter = byKey.get("CHAPTER:2")!;
    expect(chapter.title).toBe("Distribuição de Freqüências");
    expect(chapter.pageNumber).toBe(49);
  });

  it("o exercício resolvido do capítulo 1 é a questão 1.1 do grupo 1, com as partes numeradas", () => {
    const question = byKey.get("QUESTION:1:1")!;
    expect(question.kind).toBe("QUESTION");
    expect(question.parentKey).toBe("GROUP:1");
    expect(question.metadata["printed"]).toBe("1.1");
    expect(question.originalLabel).toBe("1.");
  });

  it("todo item de texto vai à visão, e o prompt leva o código impresso", () => {
    // (As partes ITEM não vão sozinhas à visão: o texto delas vem junto com o da questão.)
    for (const item of items.filter((entry) => ["QUESTION", "EXAMPLE", "CONTENT", "SUBSECTION"].includes(entry.kind))) {
      expect(item.needsMath, item.key).toBe(true);
      expect(item.latex, item.key).toBeNull();
      expect(visionPromptFor(item.metadata["visionPrompt"], item.number), item.key).toBeTruthy();
    }
    expect(byKey.get("QUESTION:1:1")!.metadata["visionPrompt"]).toBe("toledo-item:1.1");
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Toledo: a lista de exercícios do capítulo 2 e os testes 2.10", () => {
  const items = proposal("book-toledo-estatistica-v1", 49, [70, 75]);
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("os exercícios propostos 2.5 a 2.9 são questões do grupo 2, na ordem", () => {
    for (const m of [5, 6, 7, 8, 9]) expect(byKey.get(`QUESTION:2:${m}`)?.parentKey, `2.${m}`).toBe("GROUP:2");
    expect(byKey.get("QUESTION:2:6")!.number).toBe("6");
  });

  it("as partes 2.5.1 a 2.5.6 são partes do 2.5, e a solução que repete os rótulos não cria outras", () => {
    const parts = items.filter((item) => item.kind === "ITEM" && item.parentKey === "QUESTION:2:5");
    expect(parts.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
  });

  it('"2.10. Assinale a alternativa correta:" abre o grupo 2.10, com um teste por questão', () => {
    const group = byKey.get("GROUP:2.10")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    expect(MULTIPLE_CHOICE_GROUPS).toContain("2.10");
    const tests = items.filter((item) => item.kind === "QUESTION" && item.parentKey === "GROUP:2.10");
    expect(tests.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(tests[0]!.metadata["printed"]).toBe("2.10.1");
  });

  it("as respostas do fim do capítulo não viram questão nem texto aqui", () => {
    expect(items.some((item) => item.pageNumber === 74 && item.kind !== "FIGURE" && item.key.startsWith("QUESTION") && item.parentKey === "GROUP:2" && Number(item.number) > 9)).toBe(false);
    expect(items.some((item) => item.kind === "NOTE")).toBe(false);
  });
});

describe("Toledo: a tabela não é figura", () => {
  it("a tabela de frequências (colunas alinhadas) fica no texto do item, para a visão ler em LaTeX", () => {
    const items = proposal("book-toledo-estatistica-v1", 49, [70, 72]);
    const tables = items.filter((item) => item.kind === "FIGURE" && item.pageNumber === 71 && item.regions[0]!.box.y > 0.45);
    expect(tables).toHaveLength(0);
  });
});

describe("Toledo: o capítulo 8 traz a resposta no exercício", () => {
  const items = proposal("book-toledo-estatistica-v1", 412, [418, 419]);
  it("a lista 8.2.9 é o grupo 8.P, e cada exercício leva a marca da resposta impressa", () => {
    expect(items.find((item) => item.key === "GROUP:8.P")?.kind).toBe("EXERCISE_GROUP");
    const first = items.find((item) => item.key === "QUESTION:8.P:1")!;
    expect(first.metadata["answerMark"]).toBe("R.");
    expect(first.metadata["visionPrompt"]).toBe("toledo-item:1");
  });
});

describe("Toledo: as respostas do fim do capítulo", () => {
  it("cada faixa tem o seu grupo: os rótulos N.M. (auto) no capítulo 2, e a lista dos testes do capítulo 7", () => {
    const early = answerPagesOf(pagesIn(49, [70, 75]));
    expect([...early.keys()]).toContain(74);
    expect(early.get(74)![0]!.group).toBe("auto");
    expect(early.has(75)).toBe(false);
    const items = proposal("book-toledo-estatistica-respostas-v1", 49, [70, 75]);
    expect(items.filter((item) => item.kind === "ANSWER").map((item) => item.pageNumber)).toEqual([74]);
    expect(items[0]!.metadata["visionPrompt"]).toBe("toledo-resposta:auto");
    expect(visionPromptFor("toledo-resposta:7.P", null)).toContain("`7.P`");
  });

  it("as respostas do capítulo 7 e os testes dividem a mesma página", () => {
    const pages = pagesIn(107, [177, 181], 311, [410, 412]);
    const segments = answerPagesOf(pages);
    expect(segments.get(180)![0]!.group).toBe("auto");
    expect(segments.has(181)).toBe(false);
  });
});

describe("toledoAnswers: a leitura da página de respostas no formato do bloco", () => {
  it("N.M. e as partes N.M.K. ficam na resposta do exercício (uma linha só, separadas por ponto e vírgula)", () => {
    const reading = ["2.5.1. 6", "2.5.4. 13", "2.5.5. 95%", "2.7. 40%; 26,7%; 33,3%", "2.8. 5; 2", "4.4. 4.4.1. 1,705 m", "4.4.2. 1,725 m"].join("\n");
    expect(toledoAnswers(reading, "auto").split("\n")).toEqual(["Exercícios 2", "5. 2.5.1: 6; 2.5.4: 13; 2.5.5: 95%", "7. 40%; 26,7%; 33,3%", "8. 5; 2", "Exercícios 4", "4. 4.4.1: 1,705 m; 4.4.2: 1,725 m"]);
  });

  it("os testes do grupo de múltipla escolha 2.10 têm número próprio, e continuam sendo respostas de uma letra", () => {
    const answers = toledoAnswers("2.9.4. 150,5; 155,5\n2.10.1. c\n2.10.2. b\n2.10.9. b", "auto").split("\n");
    expect(answers).toEqual(["Exercícios 2", "9. 2.9.4: 150,5; 155,5", "Exercícios 2.10", "1. c", "2. b", "9. b"]);
  });

  it("a lista de numeração simples (7.P) abre com o código do grupo, e a continuação fica na resposta", () => {
    const reading = ["1. 100,0 111 124", "2. a) Variação acumulada: 53,92%", "b) Média mensal 3,66%", "3. aumento de 25%"].join("\n");
    expect(toledoAnswers(reading, "7.P").split("\n")).toEqual(["Exercícios 7.P", "1. 100,0 111 124", "2. a) Variação acumulada: 53,92%", "b) Média mensal 3,66%", "3. aumento de 25%"]);
  });
});
