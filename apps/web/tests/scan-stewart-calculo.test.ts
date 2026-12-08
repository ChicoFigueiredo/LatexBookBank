import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { escapeLatexText, hasUnreadableSymbol } from "@modules/latex/domain/latex-escape";
import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, glyphNameChar, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decodeStewartFont, decodeStewartText, STEWART_SYMBOLS } from "@modules/scan/domain/stewart-symbols";
import { composeMath } from "@modules/scan/domain/spatial-math";
import { joinText } from "@modules/scan/domain/profiles/algebra-layout";
import { PORTUGUESE, tidyLatex } from "@modules/scan/domain/profiles/stewart-layout";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import { insertLost, lostGlyphs, splitMixedSizes } from "@modules/scan/infrastructure/pdfjs-lost-glyphs";

/**
 * O *Cálculo* de Stewart, 7ª ed. (vols. 1 e 2): `book-stewart-calculo-v1` e `book-stewart-calculo-respostas-v1`.
 *
 * As páginas da fixture são recortes **reais** do volume 1 (`fixtures/scan/stewart-calculo.json`), lidos pelo mesmo
 * leitor do pdf.js: `exercicios` (pp. 46–48, seção 1.1 e a lista de Exercícios), `secao` (pp. 61–62, a seção 1.3, com
 * teoria e exemplos) e `respostas` (pp. 609–611, o apêndice das respostas ímpares).
 */

const book = captureProfile("book-stewart-calculo-v1")!;
const answers = captureProfile("book-stewart-calculo-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/stewart-calculo.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(book.decodeSpanText)(raw));

describe("os símbolos das fontes do Stewart", () => {
  it("todo símbolo da tabela é um caractere que o LaTeX do acervo sabe escrever", () => {
    for (const char of STEWART_SYMBOLS) expect(escapeLatexText(char)).not.toMatch(/[^\x20-\x7E\u00A0-\u00FF\u2014]/);
  });

  it("o nome do glifo vale em qualquer objeto de fonte, e o desconhecido vira ilegível", () => {
    // O código 3 é "=" num objeto de fonte e "+" noutro: o nome do glifo (H11005, H11001) é o que diz.
    expect(decodeStewartFont("ABCDEF+MathematicalPi-One", glyphNameChar(false, 11005))?.text).toBe("=");
    expect(decodeStewartFont("ABCDEF+MathematicalPi-One", glyphNameChar(false, 11001))?.text).toBe("+");
    expect(decodeStewartFont("ABCDEF+MathematicalPi-One", glyphNameChar(false, 99999))?.unknown).toHaveLength(1);
    expect(decodeStewartText("ABCDEF+MathematicalPi-One", glyphNameChar(false, 99999))).toMatch(//);
    // Fonte comum não é do decodificador.
    expect(decodeStewartText("Times-Roman", "abc")).toBeNull();
  });
});

describe("os glifos que o pdf.js descarta", () => {
  it("sem nada a recuperar, a lista de trechos volta como estava", () => {
    const spans = [{ text: "x", x0: 0, x1: 5, y0: 0, y1: 8, baseline: 8, size: 9, fontName: "Times-Roman", bold: false, italic: false }];
    expect(insertLost(spans as never, [])).toEqual(spans);
    expect(typeof lostGlyphs).toBe("function");
  });
});

describe("o trecho que o pdf.js juntou com corpos diferentes", () => {
  const raw = (text: string, x0: number, x1: number, baseline: number, size: number) => ({ text, x0, x1, baseline, size, fontName: "Times-Roman", endsLine: false });
  it("desfaz o subscrito colado ao texto (fn, tg): cada trecho volta com o seu corpo e a sua linha de base", () => {
    const joined = raw("2 tg", 122, 134, 286.4, 5.4);
    const runs = [raw("2", 122, 124.7, 286.4, 5.4), raw("tg", 126.9, 133.9, 285.4, 9)];
    const out = splitMixedSizes([joined], runs);
    expect(out.map((s) => [s.text, s.size])).toEqual([["2", 5.4], ["tg", 9]]);
  });

  it("deixa como está o trecho cujos pedaços não explicam o texto, ou que tem um corpo só", () => {
    const joined = raw("abc", 0, 20, 10, 9);
    expect(splitMixedSizes([joined], [raw("ab", 0, 14, 10, 9), raw("c", 14, 20, 10, 9)])).toEqual([joined]);
    expect(splitMixedSizes([joined], [raw("x", 0, 5, 10, 5), raw("y", 5, 20, 10, 9)])).toEqual([joined]);
  });
});

describe("a torre de expoentes e o índice decimal no motor espacial", () => {
  const glyph = (text: string, x0: number, baseline: number, size: number) => ({ text, x0, x1: x0 + size * 0.5 * text.length, baseline, size, prose: false });
  it("e elevado a e elevado a 10 não perde nem funde o último expoente", () => {
    const result = composeMath([glyph("e", 0, 20, 9), glyph("e", 5, 16.4, 5.4), glyph("1", 8, 14.2, 3.2), glyph("0", 9.6, 14.2, 3.2)], []);
    expect(result?.latex).toContain("e^{e^{10}}");
  });

  it("a vírgula decimal dentro do índice fica no índice (log 1,5)", () => {
    const result = composeMath([glyph("x", 0, 20, 9), glyph("1", 5, 21, 5.4), glyph(",", 7.7, 21, 5.4), glyph("5", 9, 21, 5.4)], []);
    expect(result?.latex).toContain("_{1,5}");
  });

  it("o nome de função no expoente sai em romano", () => {
    const result = composeMath([glyph("e", 0, 20, 9), glyph("2", 5, 16.4, 5.4), glyph("l", 8, 16.4, 5.4), glyph("n", 10, 16.4, 5.4), glyph("5", 13, 16.4, 5.4)], []);
    expect(result?.latex).toContain("\\operatorname{ln}");
  });
});

describe("o espaço entre a palavra e a matemática no motor espacial (Stewart)", () => {
  // Uma linha de glifos soltos, com a mesma folga de espaço do PDF: o vão vira o espaço entre palavra e fórmula.
  const row = (text: string) => {
    let x = 0;
    const glyphs: { text: string; x0: number; x1: number; baseline: number; size: number; prose: boolean }[] = [];
    for (const ch of text) {
      if (ch === " ") {
        x += 3;
        continue;
      }
      glyphs.push({ text: ch, x0: x, x1: x + 4.5, baseline: 20, size: 9, prose: false });
      x += 4.5;
    }
    return glyphs;
  };
  const latexOf = (text: string) => composeMath(row(text), [], { lexicon: true, words: PORTUGUESE.words, linking: PORTUGUESE.linking })?.latex;

  it("o verbo \"for\" fica fora da fórmula (y for, Se f for)", () => {
    expect(latexOf("y for")).toBe("$y$ for");
    expect(latexOf("Se f for")).toBe("Se $f$ for");
  });

  it("o \"e\" que fecha a linha (cm e) é conjunção, e o operando da direita pode estar na linha de baixo", () => {
    expect(latexOf("l = 2 cm e")).toBe("$l = 2 cm$ e");
  });

  it("o \"e\" entre dois ângulos ou vetores (⟩ e c) é conjunção: o colchete angular é operando", () => {
    expect(latexOf("⟨a, b⟩ e c")).toBe("$\\langle a, b\\rangle$ e $c$");
  });
});

describe("a raiz com traço no motor espacial", () => {
  const span = (text: string, x0: number, x1: number, y0: number, y1: number) => ({ text, x0, x1, y0, y1, baseline: y1 - 2, size: 9, fontName: "Times-Roman", math: false, italic: false, bold: false, prose: false });
  it("recusa o que não pode ler, em vez de inventar", () => {
    const result = composeMath([span("√", 10, 16, 0, 10), span("x", 17, 22, 2, 10)], [{ x0: 16, x1: 24, y: 1.5, thickness: 0.5 }] as never);
    // Com o traço sobre o radicando a conta é "\sqrt{x}"; sem traço bate o mesmo caminho do "√x".
    expect(result === null || /\\sqrt\{x\}/.test(result.latex)).toBe(true);
  });
});

describe("o perfil do livro", () => {
  const items = (name: string): readonly DraftItem[] => book.buildItems!(pagesOf(name));

  it("existe, entende livro e emite capítulo, seção, texto, exercício e questão", () => {
    expect(book.version).toBe(1);
    expect(book.documentKind).toBe("BOOK");
    expect(book.canContain("EXERCISE_GROUP", "QUESTION")).toBe(true);
    expect(book.canContain("QUESTION", "CHAPTER")).toBe(false);
  });

  it("lê os exercícios da seção 1.1 com a chave capítulo.seção + número", () => {
    const questions = items("exercicios").filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThan(30);
    const keys = questions.map((q) => q.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => /^QUESTION:1\.1:\d+(#\d+)?$/.test(key))).toBe(true);
    expect(questions.map((q) => q.number)).toContain("20");
    // A numeração segue em ordem na página.
    const numbers = questions.map((q) => Number(q.number)).filter((n) => Number.isFinite(n));
    expect([...numbers].sort((a, b) => a - b).slice(0, 3)).toEqual(numbers.slice(0, 3));
  });

  it("o que o perfil montou sem visão compila: nada de caractere ilegível no LaTeX", () => {
    for (const item of [...items("exercicios"), ...items("secao")]) {
      if (item.needsMath) continue;
      expect(hasUnreadableSymbol(item.latex ?? item.text), item.key).toBe(false);
    }
  });

  it("a seção 1.3 abre com teoria e exemplo", () => {
    const section = items("secao");
    expect(section.some((item) => item.kind === "SECTION" && item.number === "1.3")).toBe(true);
    expect(section.some((item) => item.kind === "CONTENT")).toBe(true);
  });

  it("todo item que pede visão leva o prompt do Stewart", () => {
    for (const item of [...items("exercicios"), ...items("secao")].filter((i) => i.needsMath)) {
      expect(String(item.metadata["visionPrompt"] ?? ""), item.key).toMatch(/^stewart-/);
      expect(item.metadata["digitalGuard"]).toBe(1);
    }
  });
});

describe("o perfil do livro em exercícios de duas células e de fórmula alta", () => {
  const cells = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/stewart-calculo-celulas.json"), "utf8")) as Record<string, RawPage[]>;
  const opening = fixture["secao"]![0]!;
  const itemsOf = (name: string): readonly DraftItem[] => book.buildItems!([opening, ...cells[name]!].map((raw) => buildLinesWith(book.decodeSpanText)(raw)));
  const byKey = (items: readonly DraftItem[], key: string) => items.find((i) => i.key === key)!;

  it("dois números na mesma linha (17. e 18. lado a lado): cada fórmula é do número da sua célula", () => {
    const items = itemsOf("celulas");
    expect(byKey(items, "QUESTION:1.3:17").text).toContain("cos x");
    expect(byKey(items, "QUESTION:1.3:17").text).not.toContain("√");
    expect(byKey(items, "QUESTION:1.3:18").text).toContain("√");
    expect(byKey(items, "QUESTION:1.3:19").text).toMatch(/2x\s*−\s*x/);
  });

  it("o expoente do número de baixo não vai para o item de cima, e a torre de expoentes sobrevive", () => {
    const items = itemsOf("torre");
    expect(byKey(items, "QUESTION:1.6:37").text).not.toMatch(/ln\s*5/);
    expect(byKey(items, "QUESTION:1.6:38").text).toMatch(/2\s*ln\s*5/);
    expect(byKey(items, "QUESTION:1.6:38").latex).toContain("e^{e^{10}}");
  });

  it("a nota de rodapé da lista (\"1. As Homework Hints…\") não vira outro item 1, e o item sem a letra da função vai para a visão", () => {
    const items = itemsOf("nota");
    expect(items.filter((i) => i.key.startsWith("QUESTION:3.6:1#"))).toEqual([]);
    expect(byKey(items, "QUESTION:3.6:1").text).not.toContain("calculadora");
    expect(byKey(items, "QUESTION:3.6:1").text).not.toContain("Homework");
    expect(byKey(items, "QUESTION:3.6:11").needsMath).toBe(true);
  });

  it("o limite da integral do primeiro item não vira cauda da instrução do intervalo", () => {
    const items = itemsOf("intervalo");
    const instruction = String(byKey(items, "QUESTION:7.6:5").metadata?.["instruction"] ?? "");
    expect(instruction).toMatch(/calcular a integral\.$/);
  });
});

describe("o perfil das respostas", () => {
  const read = (): readonly DraftItem[] => answers.buildItems!(pagesOf("respostas"));

  it("só emite ANSWER, com bloco e item na chave", () => {
    expect(answers.kinds).toEqual(["ANSWER"]);
    expect(answers.canContain(null, "ANSWER")).toBe(true);
    expect(answers.canContain(null, "QUESTION")).toBe(false);
    const found = read();
    expect(found.length).toBeGreaterThan(40);
    for (const item of found) {
      expect(item.kind).toBe("ANSWER");
      expect(item.key).toMatch(/^ANSWER:\d+\.(?:\d+|VF|RE|PS|PQ):\d+(#\d+)?$/);
      expect(item.metadata["answersTo"]).toBe("QUESTION");
      expect(item.metadata["answerGroup"]).toMatch(/^\d+\.(?:\d+|VF|RE|PS|PQ)$/);
    }
  });

  it("lê as respostas simples do bloco 1.1 e separa os itens da mesma linha", () => {
    const found = new Map(read().map((item) => [item.key, item]));
    expect(found.get("ANSWER:1.1:1")?.text).toBe("1. Sim");
    expect(found.get("ANSWER:1.1:7")?.text).toBe("7. Não");
    expect(found.get("ANSWER:1.1:5")?.text).toContain("[−85, 115]");
    expect(found.has("ANSWER:1.2:1")).toBe(true);
  });

  it("o título do apêndice não vira a resposta do item 37", () => {
    expect(read().find((item) => item.key === "ANSWER:1.1:37")?.text ?? "").not.toMatch(/Respostas para os Exerc/);
  });
});

describe("a chave do bloco, na aprovação das respostas", () => {
  it("o código da seção não colide com o do capítulo", () => {
    expect(groupKeyOf("Exercícios 1.2")).toBe("1.2");
    expect(groupKeyOf("1.2")).toBe("1.2");
    expect(groupKeyOf("1.2")).not.toBe(groupKeyOf("Exercício 1"));
    expect(groupKeyOf("Exercício 17")).toBe("17");
  });

  it("entende os blocos da revisão", () => {
    expect(groupKeyOf("1.VF")).toBe("1.VF");
    expect(groupKeyOf("Revisão 3: Testes Verdadeiro-Falso")).toBe("3.VF");
    expect(groupKeyOf("Problemas Quentes 4")).toBe("4.PQ");
    expect(groupKeyOf(null)).toBeNull();
  });
});

describe("o acabamento do LaTeX do perfil", () => {
  it("separa duas matemáticas coladas, tira a vazia e junta os apóstrofos da derivada", () => {
    expect(tidyLatex("$a$$b$")).toBe("$a$ $b$");
    expect(tidyLatex("o sentido é $$ para baixo")).toBe("o sentido é  para baixo");
    expect(tidyLatex("$f ' ' ' (t)$")).toBe("$f ''' (t)$");
    // A conta em destaque também, e o apóstrofo não se separa do expoente que vem logo depois ("Double superscript").
    expect(tidyLatex("assim \\[ f ' ' ' (x) = 6 \\] e $r ' ^{2}$")).toBe("assim \\[ f ''' (x) = 6 \\] e $r '^{2}$");
    // Número ímpar de cifrões não é matemática bem formada: fica como está.
    expect(tidyLatex("custa \\$ 5 e $x")).toBe("custa \\$ 5 e $x");
    expect(tidyLatex("custa \\$5 e $x$")).toBe("custa \\$5 e $x$");
  });
});

describe("a palavra hifenizada que a matemática leva pela metade", () => {
  it("o resto da palavra volta para o texto, e a pontuação continua em matemática", () => {
    expect(joinText(["esgotam todas as possibilida-", "$des.$ Considere"])).toBe("esgotam todas as possibilidades$.$ Considere");
    expect(joinText(["esgotam as possibilida-", "$des$ e mais"])).toBe("esgotam as possibilidades e mais");
    // O hífen de verdade antes de uma variável não se come.
    expect(joinText(["a reta r-", "$x$ e"])).toBe("a reta r- $x$ e");
  });
});

describe("os prompts de visão", () => {
  it("o do item, o da teoria e o da resposta são três, e o item leva o número", () => {
    const item = visionPromptFor("stewart-item", "27");
    expect(item).toContain("27");
    expect(visionPromptFor("stewart-teoria", null)).not.toBe(item);
    expect(visionPromptFor("stewart-resposta", "27")).not.toBe(item);
  });
});
