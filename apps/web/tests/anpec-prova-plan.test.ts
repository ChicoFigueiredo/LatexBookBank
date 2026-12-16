import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { latexProblem } from "@modules/scan/domain/latex-guard";
import { countProvas, planAnpecProva, type Transcricao } from "@modules/scan/domain/anpec-prova-plan";

const item = (indice: number, resposta: string, tags: string[] = []) => ({
  indice,
  letra: "abcde"[indice]!,
  rotulo: `(${indice})`,
  texto: `Afirmação ${indice} com $x_${indice}$.`,
  resposta,
  tags,
});

const FIXTURE: Transcricao = {
  ano: 2027,
  banca: "ANPEC",
  capitulos: [
    {
      ordem: 1,
      prova: "Macroeconomia",
      slug: "macroeconomia",
      paginas: [1, 16],
      anexos: [],
      questoes: [
        {
          numero: 2,
          secao: null,
          prova: "macroeconomia",
          chave: "ANPEC:2027:macroeconomia:2",
          paginas: [5],
          tipo: "vf",
          enunciado: "Avalie como verdadeiras ou falsas:",
          itens: [item(0, "V"), item(1, "Anulado", ["anulada"]), item(2, "F"), item(3, "V"), item(4, "F")],
          resposta: "",
          tags: [],
        },
        {
          numero: 3,
          secao: null,
          prova: "macroeconomia",
          chave: "ANPEC:2027:macroeconomia:3",
          paginas: [6],
          tipo: "numerica",
          enunciado: "Determine a renda de equilíbrio.",
          itens: [],
          resposta: "75",
          tags: [],
        },
      ],
    },
    {
      ordem: 2,
      prova: "Economia Brasileira",
      slug: "economia-brasileira",
      paginas: [35, 51],
      anexos: [],
      questoes: [
        { numero: 1, secao: "objetiva", prova: "economia-brasileira", chave: "ANPEC:2027:economia-brasileira:1", paginas: [38], tipo: "vf", enunciado: "A respeito de:", itens: [item(0, "F"), item(1, "V"), item(2, "F"), item(3, "V"), item(4, "V")], resposta: "", tags: [] },
        { numero: 1, secao: "discursiva", prova: "economia-brasileira-discursiva", chave: "ANPEC:2027:economia-brasileira-discursiva:1", paginas: [51], tipo: "discursiva", enunciado: "Disserte.", itens: [], resposta: "", tags: [] },
      ],
    },
  ],
};

describe("planAnpecProva (ADR 0025)", () => {
  const plan = planAnpecProva(FIXTURE);
  const byRef = (ref: string) => plan.find((node) => node.ref === ref)!;

  it("cria um capítulo por prova, na ordem, e as seções da Economia Brasileira", () => {
    const chapters = plan.filter((node) => node.kind === "CHAPTER").map((node) => node.title);
    expect(chapters).toEqual(["Macroeconomia", "Economia Brasileira"]);
    const sections = plan.filter((node) => node.kind === "SECTION").map((node) => [node.parent, node.title]);
    expect(sections).toEqual([
      ["cap:economia-brasileira", "Prova objetiva"],
      ["cap:economia-brasileira", "Prova discursiva"],
    ]);
  });

  it("faz de cada item uma subquestão livre com a Resposta do gabarito e o rótulo original", () => {
    const parent = byRef("q:ANPEC:2027:macroeconomia:2");
    expect(parent.question?.statementLatex).toBe("Avalie como verdadeiras ou falsas:");
    expect(parent.question?.answerLatex).toBe("");
    const children = plan.filter((node) => node.parent === parent.ref);
    expect(children.map((node) => node.originalLabel)).toEqual(["(0)", "(1)", "(2)", "(3)", "(4)"]);
    expect(children.map((node) => node.question?.answerLatex)).toEqual(["V", "Anulado", "F", "V", "F"]);
    expect(children.every((node) => node.question?.boundToParent === false)).toBe(true);
    expect(children.map((node) => node.chave)).toEqual([0, 1, 2, 3, 4].map((k) => `ANPEC:2027:macroeconomia:2:${k}`));
  });

  it("marca o item anulado com a tag anulada e dá banca, ano e matéria a pai e filhas", () => {
    const annulled = byRef("q:ANPEC:2027:macroeconomia:2:1");
    expect(annulled.tags.map((tag) => tag.name)).toEqual(["ANPEC 2027", "Macroeconomia", "anulada"]);
    for (const node of plan.filter((n) => n.question !== null)) {
      expect(node.question?.board).toBe("ANPEC");
      expect(node.question?.year).toBe(2027);
      expect(node.question?.nickname).toBe(node.chave);
      expect(node.tags.some((tag) => tag.kind === "SUBJECT")).toBe(true);
    }
  });

  it("deixa a numérica sem filhas e com a Resposta de dois algarismos", () => {
    const numeric = byRef("q:ANPEC:2027:macroeconomia:3");
    expect(numeric.question?.answerLatex).toBe("75");
    expect(plan.filter((node) => node.parent === numeric.ref)).toEqual([]);
  });

  it("separa as chaves da objetiva e da discursiva, que repetem a numeração", () => {
    expect(byRef("q:ANPEC:2027:economia-brasileira:1").parent).toBe("cap:economia-brasileira:objetiva");
    const discursive = byRef("q:ANPEC:2027:economia-brasileira-discursiva:1");
    expect(discursive.parent).toBe("cap:economia-brasileira:discursiva");
    expect(discursive.question?.answerLatex).toBe("");
  });

  it("ancora cada questão na página do PDF, com a caixa medida quando houver", () => {
    const boxes = new Map([[5, { pageNumber: 5, x: 0.1, y: 0.2, width: 0.7, height: 0.5 }]]);
    const measured = planAnpecProva(FIXTURE, { boxes }).find((node) => node.ref === "q:ANPEC:2027:macroeconomia:2")!;
    expect(measured.anchors).toEqual([{ pageNumber: 5, x: 0.1, y: 0.2, width: 0.7, height: 0.5 }]);
    expect(byRef("q:ANPEC:2027:macroeconomia:3").anchors[0]?.pageNumber).toBe(6);
  });

  it("conta questões, subquestões, numéricas e anuladas por prova", () => {
    expect(countProvas(FIXTURE)[0]).toMatchObject({ prova: "Macroeconomia", questoes: 2, subquestoes: 5, numericas: 1, anuladas: 1, semResposta: 0 });
  });
});

/** As transcrições reais dos exames que estão nesta máquina (um `transcricao.json` por ano): a forma do gabarito e o LaTeX sem problema. */
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const YEARS = existsSync(ROOT)
  ? readdirSync(ROOT).filter((dir) => /^\d{4}$/.test(dir) && existsSync(path.join(ROOT, dir, "transcricao.json")))
  : [];
describe.skipIf(YEARS.length === 0).each(YEARS)("transcrição do Exame ANPEC %s", (year) => {
  const real = JSON.parse(readFileSync(path.join(ROOT, year, "transcricao.json"), "utf8")) as Transcricao;

  it("é do ano certo e tem as cinco provas na ordem oficial, 10 questões objetivas cada, e nenhuma resposta vazia nas objetivas", () => {
    expect(String(real.ano)).toBe(year);
    expect(real.capitulos.map((c) => c.prova)).toEqual(["Macroeconomia", "Estatística", "Economia Brasileira", "Matemática", "Microeconomia"]);
    for (const row of countProvas(real)) expect(row.semResposta).toBe(0);
    for (const cap of real.capitulos) {
      expect(cap.questoes.filter((q) => q.tipo !== "discursiva")).toHaveLength(10);
      for (const q of cap.questoes) {
        if (q.tipo === "vf") expect(q.itens.map((i) => i.resposta).every((r) => ["V", "F", "Anulado"].includes(r))).toBe(true);
        if (q.tipo === "numerica") expect(q.resposta).toMatch(/^(\d\d|Anulado)$/);
      }
    }
  });

  it("não deixa `\\fbox{?}` nem LaTeX com problema óbvio", () => {
    const texts = real.capitulos.flatMap((c) => c.questoes.flatMap((q) => [q.enunciado, ...q.itens.map((i) => i.texto)]));
    expect(texts.filter((t) => t.includes("\\fbox{?}"))).toEqual([]);
    const bad = texts.map((t) => [latexProblem(t), t.slice(0, 50)] as const).filter(([problem]) => problem !== null);
    expect(bad).toEqual([]);
  });
});
