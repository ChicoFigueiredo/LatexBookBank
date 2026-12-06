import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { colorGraphics } from "@modules/scan/domain/color-boxes";
import { buildLines, type Graphic, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildVocabulary, capsRun, cleanTitle, hasImpossibleToken, romanPrefix, theoryLineKind, titleReading } from "@modules/scan/domain/profiles/aritmetica-teoria";
import { aritmeticaTeoriaPrompt } from "@modules/scan/domain/profiles/aritmetica-teoria-prompt";
import { theorySignals } from "@modules/scan/domain/profiles/book-baldor-aritmetica-v1";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * A teoria da *Aritmética* de Baldor (`book-baldor-aritmetica-v1`, versão 3): o parágrafo, a definição, o
 * exemplo e o problema resolvido viram o corpo da seção, na ordem do livro, e o exercício continua como
 * era na versão 2.
 *
 * As páginas da fixture são recortes **reais** do PDF OCR do livro (camada de texto do tesseract mais os
 * gráficos de cor da análise da página), em `fixtures/scan/baldor-aritmetica-teoria.json`:
 * - `conjuntos` — pp. 14–15: o título "UNIDADES" que o OCR leu "NINANES";
 * - `leyes` — pp. 59–65: o capítulo da suma, com o exercício da p. 61 e as cinco leis em medalhões;
 * - `potencias` — p. 156: a caixa de exemplos com as contas em duas colunas;
 * - `radicales` — pp. 358–359: a fração e o radical empilhados que o OCR lê como palavras;
 * - `mcd` — pp. 211–213: o capítulo do m. c. d., com problemas resolvidos ("1) Hallar el m. c. d. de…") e dois blocos de exercício.
 *
 * O vocabulário que julga os títulos vem das páginas que a execução recebe: com poucas páginas, mais
 * títulos ficam em dúvida do que no livro todo, e por isso os testes afirmam sobre os que a fixture sustenta.
 */

const profile = captureProfile("book-baldor-aritmetica-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/baldor-aritmetica-teoria.json"), "utf8")) as Record<string, RawPage[]>;

const propose = (name: keyof typeof fixture & string) => buildProposal(fixture[name]!.map((raw) => buildLines(raw)), profile).items;
const sectionTitled = (items: readonly ProposedItem[], title: string) => items.find((item) => item.kind === "SECTION" && item.title === title)!;
const bodyOf = (items: readonly ProposedItem[], parent: ProposedItem) => items.filter((item) => item.kind === "CONTENT" && item.parentKey === parent.key);

describe("o perfil, versão 3", () => {
  it("emite corpo: a versão, o tipo CONTENT e o que cada nível pode conter", () => {
    expect(profile.version).toBe(3);
    expect(profile.settings.emitContent).toBe(true);
    expect(profile.kinds).toContain("CONTENT");
  });

  it("o prompt da visão para a teoria está registrado e não é o do exercício", () => {
    const theory = visionPromptFor("aritmetica-teoria", "");
    expect(theory).toBe(aritmeticaTeoriaPrompt());
    expect(theory).not.toBe(visionPromptFor("aritmetica-item", ""));
    // O termo definido em vermelho versal é texto, e a figura não é.
    expect(theory).toContain("vermelho versal");
    expect(theory).toContain("NÃO são texto");
  });
});

describe("a teoria vira o corpo da seção", () => {
  const items = propose("leyes");

  it("o parágrafo vai para a seção a que pertence, e a seção para o capítulo", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    const section = sectionTitled(items, "Leyes de la suma");
    expect(section.parentKey).toBe(chapter.key);
    const body = bodyOf(items, section);
    expect(body).toHaveLength(1);
    expect(body[0]!.text).toMatch(/^Las leyes de la suma son cinco: ley de uniformidad/);
    expect(body[0]!.pageNumber).toBe(63);
  });

  it("a ordem dos itens é a ordem do livro: o corpo vem depois do título e antes da seção seguinte", () => {
    const positions = items.map((item) => item.key);
    const section = sectionTitled(items, "I. Ley de uniformidad");
    const next = sectionTitled(items, "II. Ley conmutativa");
    const body = bodyOf(items, section);
    expect(body.length).toBeGreaterThanOrEqual(5);
    for (const paragraph of body) {
      expect(positions.indexOf(paragraph.key)).toBeGreaterThan(positions.indexOf(section.key));
      expect(positions.indexOf(paragraph.key)).toBeLessThan(positions.indexOf(next.key));
    }
    // A numeração de itens do livro ("1)", "2)") fica no texto.
    expect(body.map((paragraph) => paragraph.text.slice(0, 2))).toContain("1)");
  });

  it("o que vem antes da primeira seção é o corpo do capítulo", () => {
    const mcd = propose("mcd");
    const chapter = mcd.find((item) => item.kind === "CHAPTER")!;
    const body = bodyOf(mcd, chapter);
    expect(body.length).toBeGreaterThanOrEqual(5);
    expect(body[0]!.text).toContain("de dos o más números es el mayor número que los divide");
    // E todo o corpo vem antes da primeira seção.
    const order = mcd.map((item) => item.key);
    const firstSection = mcd.find((item) => item.kind === "SECTION")!;
    expect(body.every((paragraph) => order.indexOf(paragraph.key) < order.indexOf(firstSection.key))).toBe(true);
  });

  it("a teoria carrega a região do recorte e confiança própria, e o conjunto não cai no capítulo errado", () => {
    for (const item of items.filter((candidate) => candidate.kind === "CONTENT")) {
      expect(item.regions.length).toBeGreaterThan(0);
      expect(item.regions.every((region) => region.pageNumber >= 59 && region.pageNumber <= 65)).toBe(true);
      expect(item.parentKey).not.toBeNull();
    }
  });

  it("o que a camada não explica vai à visão com o prompt da teoria; a prosa limpa, não", () => {
    const formula = items.find((item) => item.kind === "CONTENT" && item.text.startsWith("2+3+4=3+2+4"))!;
    expect(formula.needsMath).toBe(true);
    expect(formula.metadata["visionPrompt"]).toBe("aritmetica-teoria");
    const prose = items.find((item) => item.kind === "CONTENT" && item.text === "El orden de los sumandos no altera la suma.")!;
    expect(prose.needsMath).toBe(false);
  });
});

describe("a fórmula que a camada de texto não leu", () => {
  const items = propose("leyes");

  it("o vão depois de um ':' é a fórmula em destaque: o parágrafo vai à visão, com o recorte descendo até ela", () => {
    const paragraph = items.find((item) => item.kind === "CONTENT" && item.text.startsWith("2) En la suma 12 + 15, puesto que"))!;
    expect(paragraph.needsMath).toBe(true);
    expect(paragraph.evidence.join(" ")).toContain("trecho que a camada de texto não leu");
    // Duas linhas de texto cabem em ~3,5% da altura da página; o recorte inclui a fórmula embaixo.
    expect(paragraph.regions[0]!.box.height).toBeGreaterThan(0.06);
  });

  it("o traço solto onde havia fração marca o parágrafo, e a prosa limpa não", () => {
    expect(theorySignals("Sea la fracción - Vamos a demostrar que").join(" ")).toContain("traço solto");
    expect(theorySignals("la raíz enésima de -").join(" ")).toContain("traço solto");
    expect(theorySignals("Base media o paralela media de —-figura47|.———").join(" ")).toContain("traço solto");
    // A linha de tabela lida como letras ("kℓ hℓ daℓ ℓ dℓ cℓ mℓ"): quatro trechos e nenhuma palavra de verdade.
    expect(theorySignals("ke he das £ de [94 m£").join(" ")).toContain("linha sem palavra de verdade");
    expect(theorySignals("El orden de los sumandos no altera la suma.")).toEqual([]);
    expect(theorySignals("Las leyes de la suma son cinco - uniformidad, conmutativa.")).toEqual([]);
  });
});

describe("a fração e o radical empilhados que o OCR lê como palavras", () => {
  const items = propose("radicales");
  const body = items.filter((item) => item.kind === "CONTENT" && item.pageNumber === 359).slice(0, 3);

  it("a fórmula no meio da frase não parte o parágrafo: três trechos na p. 359, e não cinco", () => {
    expect(body).toHaveLength(3);
    expect(body[0]!.text).toContain("En efecto: según la definición de raíz");
    expect(body[0]!.text).toContain("tencia n reproduce el quebrado a");
    expect(body[1]!.text).toContain("Elevemos ya a la potencia enésima");
    expect(body[1]!.text).toContain("raíz enésima de -");
    expect(body[2]!.text).toMatch(/^Esta propiedad es la ley distributiva/);
  });

  it("os dois primeiros vão à visão, com o motivo, e o recorte desce até o denominador", () => {
    for (const paragraph of body.slice(0, 2)) {
      expect(paragraph.needsMath).toBe(true);
      expect(paragraph.evidence.join(" ")).toContain("fração ou radical embutido");
      // Cinco linhas de texto e as de numerador e denominador no meio: bem mais alto que o texto corrido.
      expect(paragraph.regions[0]!.box.height).toBeGreaterThan(0.08);
    }
    expect(body[2]!.needsMath).toBe(false);
  });

  it("a letra que o espanhol não tem, no meio de palavras, denuncia o radical; unidade e variável não", () => {
    expect(hasImpossibleToken("tendremos: Ya Ñl luego, ya es la")).toBe(true);
    expect(hasImpossibleToken("el cociente de aB entre dos números")).toBe(true);
    expect(hasImpossibleToken("De dag a hg uno, a Mg tres, a Gm cuatro")).toBe(false);
    expect(hasImpossibleToken("Multiplicando por m, quedará Dm y dm.")).toBe(false);
    expect(hasImpossibleToken("El orden de los sumandos no altera la suma.")).toBe(false);
    expect(hasImpossibleToken("Sr. Pérez dijo que sí")).toBe(false);
  });

  it("o termo em versal que abre a frase vem maior no OCR e não é fração", () => {
    const concepts = propose("conjuntos");
    expect(concepts.some((item) => item.kind === "CONTENT" && item.evidence.join(" ").includes("fração ou radical embutido"))).toBe(false);
  });
});

describe("a caixa de exemplos em duas colunas", () => {
  const items = propose("potencias");
  const boxes = items.filter((item) => item.kind === "CONTENT" && item.evidence.join(" ").includes("caixa de exemplos"));

  it("nada some: a caixa vira um trecho só, com as duas colunas e o item que o OCR deixou sozinho", () => {
    const examples = boxes.find((item) => item.text.includes("1) 3 + 3=35"))!;
    expect(examples).toBeDefined();
    expect(examples.text).toContain("3) 2”");
    expect(examples.text).toContain('4)a-a"=a"');
    // E nenhum outro trecho carrega o 4) sozinho.
    expect(items.filter((item) => item.kind === "CONTENT" && item.text.startsWith("4)"))).toHaveLength(0);
  });

  it("vai à visão com o recorte da caixa inteira (a caixa de baixo da p. 156 tem 9,7% da altura)", () => {
    const examples = boxes.find((item) => item.text.includes("1) 3 + 3=35"))!;
    expect(examples.needsMath).toBe(true);
    expect(examples.metadata["visionPrompt"]).toBe("aritmetica-teoria");
    expect(examples.regions[0]!.box.height).toBeGreaterThan(0.09);
    expect(examples.regions[0]!.box.width).toBeGreaterThan(0.8);
  });

  it("a divisão armada na coluna da direita (p. 213) também leva a caixa inteira, com o problema resolvido dentro", () => {
    const box = propose("mcd").find((item) => item.kind === "CONTENT" && item.evidence.join(" ").includes("caixa de exemplos"))!;
    expect(box.text).toContain("1) Hallar el m. c. d. de 150 y 25");
    expect(box.text).toContain("2) Hallar el m. c. d. de 2,227 y 2,125");
    expect(box.needsMath).toBe(true);
  });

  it("a teoria sem caixa de exemplos em duas colunas segue o caminho normal", () => {
    expect(propose("conjuntos").some((item) => item.evidence.join(" ").includes("caixa de exemplos"))).toBe(false);
  });
});

describe("o medalhão numerado", () => {
  const items = propose("leyes");

  it("cada lei da suma é uma seção, com o ordinal romano que o livro imprime", () => {
    const titles = items.filter((item) => item.kind === "SECTION" && /^[IV]+\. /.test(item.title ?? "")).map((item) => item.title);
    expect(titles).toEqual(["I. Ley de uniformidad", "II. Ley conmutativa", "III. Ley asociativa", "IV. Ley disociativa", "V. Ley de monotonía"]);
  });

  it("a seção nasce do medalhão e do título vermelho, lidos pela cor da página", () => {
    const section = sectionTitled(items, "II. Ley conmutativa");
    expect(section.evidence.join(" ")).toContain("medalhão");
    const graphics = fixture["leyes"]!.flatMap((raw) => raw.graphics);
    expect(graphics.filter((graphic) => graphic.kind === "color-medal").length).toBeGreaterThanOrEqual(5);
    expect(graphics.filter((graphic) => graphic.kind === "color-title").length).toBeGreaterThanOrEqual(5);
  });

  it("o título sem ordinal (Paréntesis) e o título embutido na frase também são seções", () => {
    const sections = items.filter((item) => item.kind === "SECTION").map((item) => item.title);
    expect(sections).toContain("Paréntesis");
    expect(sections).toContain("Su uso como signos de agrupación");
    const embedded = propose("conjuntos").find((item) => item.kind === "SECTION" && item.title === "Relatividad de los términos conjunto y elemento")!;
    expect(embedded).toBeDefined();
  });
});

describe("o problema resolvido não vira exercício", () => {
  const items = propose("mcd");
  const groups = items.filter((item) => item.kind === "EXERCISE_GROUP");
  const questions = items.filter((item) => item.kind === "QUESTION");

  it("o enunciado resolvido (1) Hallar el m. c. d. de 18, 12 y 6) e a solução ficam no corpo da seção", () => {
    const solved = items.filter((item) => item.kind === "CONTENT" && item.text.startsWith("1) Hallar el m. c. d. de 18, 12 y 6."));
    expect(solved).toHaveLength(1);
    expect(solved[0]!.parentKey).toBe(items.find((item) => item.kind === "CHAPTER")!.key);
    expect(items.some((item) => item.kind === "CONTENT" && item.text.startsWith("El número menor 6 divide a 18 y a 12"))).toBe(true);
  });

  it("nenhum problema resolvido aparece entre as questões; só os blocos do Ejercicio têm filhos", () => {
    expect(groups).toHaveLength(2);
    expect(questions.some((item) => item.text.includes("Hallar el m. c. d. de 18, 12"))).toBe(false);
    expect(questions.some((item) => item.text.includes("Hallar el m. c. d. de 150 y 25"))).toBe(false);
    expect(questions.every((item) => groups.some((group) => group.key === item.parentKey))).toBe(true);
  });
});

describe("o título da seção", () => {
  it("o que o OCR inventou (NINANES) não vira título: fica sem nome e vai à revisão", () => {
    const items = propose("conjuntos");
    const unnamed = items.filter((item) => item.kind === "SECTION" && item.title === null);
    expect(unnamed.length).toBeGreaterThanOrEqual(1);
    expect(items.some((item) => /ninanes/i.test(item.title ?? ""))).toBe(false);
    for (const section of unnamed) {
      expect(section.reviewState).toBe("NEEDS_REVIEW");
      expect(section.evidence.join(" ")).toMatch(/confira no recorte/);
    }
    // A teoria que o título perdido encabeça continua no corpo da seção sem nome.
    expect(bodyOf(items, unnamed[0]!).length).toBeGreaterThan(0);
  });

  it("o ordinal que o OCR leu Ll. volta a II.", () => {
    expect(propose("leyes").some((item) => /^Ll\./.test(item.title ?? ""))).toBe(false);
  });

  it("o título de livro lido corretamente vai sem revisão", () => {
    expect(sectionTitled(propose("leyes"), "Leyes de la suma").reviewState).toBe("AUTO_ACCEPTABLE");
  });
});

describe("o exercício não muda", () => {
  const items = propose("mcd");
  const [first, second] = items.filter((item) => item.kind === "EXERCISE_GROUP");

  it("o bloco da p. 212 tem os itens, com número, enunciado e resposta no texto", () => {
    const questions = items.filter((item) => item.kind === "QUESTION" && item.parentKey === first!.key);
    expect(questions.slice(0, 10).map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(questions[0]!.text).toBe("1. 15y 30 R.15");
    expect(questions[4]!.text).toBe("5. 18y 24 R.6");
    expect(questions[0]!.metadata["instruction"]).toBeDefined();
  });

  it("o bloco da p. 213 também", () => {
    const questions = items.filter((item) => item.kind === "QUESTION" && item.parentKey === second!.key);
    expect(questions.slice(0, 3).map((item) => item.text)).toEqual(["1. 137y2,603 R. 137", "2. 1,189y 123,656 R. 1,189", "3. 144 y 520 R.8"]);
  });

  it("a questão da Suma (p. 61) continua com o enunciado inteiro, e a teoria do capítulo não entra nela", () => {
    const leyes = propose("leyes");
    const eight = leyes.find((item) => item.kind === "QUESTION" && item.number === "8")!;
    expect(eight.text).toContain("Representar gráficamente las sumas");
    const questions = leyes.filter((item) => item.kind === "QUESTION");
    expect(questions.some((item) => /Las leyes de la suma son cinco/.test(item.text))).toBe(false);
    expect(questions.every((item) => leyes.some((group) => group.kind === "EXERCISE_GROUP" && group.key === item.parentKey))).toBe(true);
  });
});

describe("a leitura do título (aritmetica-teoria)", () => {
  const vocabulary = buildVocabulary([
    "Sumar dos o más conjuntos que no tienen elementos comunes",
    "El conjunto suma contiene todos los elementos",
    "Las leyes de la suma son cinco",
    "LEYES DE LA SUMA",
    "NOMENCLATURA",
    "NOMENCLATURA",
    "La nomenclatura de los números",
  ]);

  it("o título cujas palavras o livro confirma é lido", () => {
    expect(titleReading("Leyes de la suma", vocabulary).credible).toBe(true);
    expect(titleReading("Nomenclatura", vocabulary).credible).toBe(true);
  });

  it("a palavra que só existe no próprio título não se confirma sozinha", () => {
    const reading = titleReading("Ninanes", buildVocabulary(["NINANES"]));
    expect(reading.credible).toBe(false);
    expect(reading.doubtful).toBe(false);
    expect(reading.unknown).toEqual(["ninanes"]);
  });

  it("o título com uma palavra desconhecida entre várias vai ao 'em dúvida', não ao descarte", () => {
    const reading = titleReading("Leyes de la suma dobles", vocabulary);
    expect(reading.credible).toBe(false);
    expect(reading.doubtful).toBe(true);
    expect(reading.unknown).toEqual(["dobles"]);
  });

  it("o número romano do título não conta como palavra", () => {
    expect(titleReading("II. Leyes de la suma", vocabulary).credible).toBe(true);
  });

  it("os ordinais romanos que o OCR erra voltam ao que o livro imprime", () => {
    expect(romanPrefix("L.")).toBe("I");
    expect(romanPrefix("Ll.")).toBe("II");
    expect(romanPrefix("Iv.")).toBe("IV");
    expect(romanPrefix("Texto")).toBeNull();
  });

  it("o começo versal da linha: título sozinho, título embutido, e o lixo da frente fora", () => {
    expect(capsRun("SUMA DE CONJUNTOS")).toMatchObject({ title: "SUMA DE CONJUNTOS", whole: true });
    const embedded = capsRun("CIFRAS O GUARISMOS son los signos que se emplean");
    expect(embedded).toMatchObject({ title: "CIFRAS O GUARISMOS", whole: false });
    expect(embedded?.rest).toBe("son los signos que se emplean");
    expect(capsRun("190 || RACIONALIZAR EL DENOMINADOR es transformar")).toMatchObject({ title: "RACIONALIZAR EL DENOMINADOR", whole: false });
    // O traço do filete lido como letra solta na frente ("| í - PROPORCIÓN…"): lixo de uma letra, e o título é o que vem depois.
    expect(capsRun("| í - PROPORCIÓN GEOMÉTRICA O EQUICOCIENTE es la igualdad")).toMatchObject({ title: "PROPORCIÓN GEOMÉTRICA O EQUICOCIENTE", whole: false });
    expect(capsRun("El conjunto suma")).toBeNull();
  });

  it("o título como se escreve: caixa baixa, ordinal, sigla e lixo do fim", () => {
    expect(cleanTitle("NÚMERO DÍGITO")).toBe("Número dígito");
    expect(cleanTitle("L. LEY DE UNIFORMIDAD")).toBe("I. Ley de uniformidad");
    expect(cleanTitle("MÉTODOS PARA HALLAR EL M. C. D.")).toBe("Métodos para hallar el M. C. D.");
    expect(cleanTitle("NOMENCLATURA ,")).toBe("Nomenclatura");
    expect(cleanTitle("ESTUDIO DEL SISTEMA,DECIMAL")).toBe("Estudio del sistema, decimal");
    expect(cleanTitle("CAPACIDAD 0 PESO")).toBe("Capacidad o peso");
  });

  it("a linha de teoria: prosa, o que está fora da coluna e o lixo de figura", () => {
    const geometry = { x0: 134, x1: 1100, left: 134, right: 1106, width: 1262 };
    expect(theoryLineKind("Se halla el residuo entre 9 del sustraendo y de la diferencia", geometry)).toBe("prose");
    expect(theoryLineKind("Suma de dos conjuntos disjuntos", { ...geometry, x0: 400, x1: 700 })).toBe("aside");
    expect(theoryLineKind("HE 4 4 e———[————]", geometry)).toBe("junk");
    expect(theoryLineKind("Figura 20 !", geometry)).toBe("junk");
  });
});

describe("a análise de cor: o medalhão e o título em vermelho", () => {
  const PW = 600;
  const PH = 850;
  const canvas = () => {
    const data = new Uint8ClampedArray(PW * PH * 4).fill(255);
    const paint = (x0: number, y0: number, x1: number, y1: number, [r, g, b]: readonly [number, number, number]) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([r, g, b, 255], (y * PW + x) * 4);
    };
    return { data, paint };
  };
  // As cores medidas na p. 63 do livro: o medalhão azul-ardósia e o vermelho do título.
  const SLATE = [136, 130, 165] as const;
  const TITLE_RED = [170, 0, 0] as const;
  const kinds = (graphics: readonly Graphic[], kind: Graphic["kind"]) => graphics.filter((graphic) => graphic.kind === kind);
  const run = (data: Uint8ClampedArray) => colorGraphics({ width: PW, height: PH, data }, { width: 1262, height: 1789 });

  it("o medalhão na margem e o filete vermelho da mesma altura saem como medalhão e título", () => {
    const { data, paint } = canvas();
    paint(20, 200, 50, 223, SLATE);
    paint(70, 203, 215, 217, TITLE_RED);
    const graphics = run(data);
    const [medal] = kinds(graphics, "color-medal");
    const [title] = kinds(graphics, "color-title");
    expect(medal).toBeDefined();
    expect(title).toBeDefined();
    // Pontos da página, e o título começa à direita do medalhão e na altura dele.
    expect(title!.x0).toBeGreaterThan(medal!.x1);
    expect(Math.abs((title!.y0 + title!.y1) / 2 - (medal!.y0 + medal!.y1) / 2)).toBeLessThan(1789 * 0.02);
  });

  it("a caixa de exemplos no amarelo saturado sai como color-example; a do exercício, não", () => {
    const saturated = canvas();
    saturated.paint(60, 80, 540, 300, [240, 216, 96]);
    expect(kinds(run(saturated.data), "color-example")).toHaveLength(1);
    const exercise = canvas();
    exercise.paint(60, 80, 540, 300, [255, 250, 186]);
    expect(kinds(run(exercise.data), "color-example")).toHaveLength(0);
    // A faixa lateral ocre e a figura bege também não.
    const others = canvas();
    others.paint(560, 0, 600, 850, [190, 160, 90]);
    others.paint(60, 350, 540, 500, [232, 214, 170]);
    expect(kinds(run(others.data), "color-example")).toHaveLength(0);
  });

  it("o medalhão sem título vermelho é só medalhão", () => {
    const { data, paint } = canvas();
    paint(20, 200, 50, 223, SLATE);
    const graphics = run(data);
    expect(kinds(graphics, "color-medal")).toHaveLength(1);
    expect(kinds(graphics, "color-title")).toHaveLength(0);
  });

  it("a mancha azul-ardósia no meio da página não é medalhão, e o vermelho sozinho não é título", () => {
    const { data, paint } = canvas();
    paint(280, 400, 310, 423, SLATE);
    paint(70, 600, 215, 614, TITLE_RED);
    const graphics = run(data);
    expect(kinds(graphics, "color-medal")).toHaveLength(0);
    expect(kinds(graphics, "color-title")).toHaveLength(0);
  });
});
