import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { latexProblem } from "@modules/scan/domain/latex-guard";
import { countProvas, figureMarker, placeFigures, planAnpecProva, type Transcricao } from "@modules/scan/domain/anpec-prova-plan";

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
    {
      ordem: 3,
      prova: "Estatística",
      slug: "estatistica",
      paginas: [18, 52],
      anexos: [],
      questoes: [
        { numero: 1, secao: "prova-a", prova: "estatistica", chave: "ANPEC:2027:estatistica:1", paginas: [20], tipo: "vf", enunciado: "Julgue:", itens: [item(0, "V"), item(1, "V"), item(2, "F"), item(3, "F"), item(4, "V")], resposta: "", tags: [] },
        { numero: 1, secao: "prova-b", prova: "estatistica-b", chave: "ANPEC:2027:estatistica-b:1", paginas: [37], tipo: "numerica", enunciado: "Encontre w.", itens: [], resposta: "25", tags: [] },
      ],
    },
  ],
};

describe("planAnpecProva (ADR 0025)", () => {
  const plan = planAnpecProva(FIXTURE);
  const byRef = (ref: string) => plan.find((node) => node.ref === ref)!;

  it("cria um capítulo por prova, na ordem, e as seções da Economia Brasileira", () => {
    const chapters = plan.filter((node) => node.kind === "CHAPTER").map((node) => node.title);
    expect(chapters).toEqual(["Macroeconomia", "Economia Brasileira", "Estatística"]);
    const sections = plan.filter((node) => node.kind === "SECTION").map((node) => [node.parent, node.title]);
    expect(sections).toEqual([
      ["cap:economia-brasileira", "Prova objetiva"],
      ["cap:economia-brasileira", "Prova discursiva"],
      ["cap:estatistica", "Prova A"],
      ["cap:estatistica", "Prova B"],
    ]);
  });

  it("põe a prova B de Estatística (2022) numa seção própria, com a chave estatistica-b, sem colidir com a prova A", () => {
    const a = byRef("q:ANPEC:2027:estatistica:1");
    const b = byRef("q:ANPEC:2027:estatistica-b:1");
    expect(a.parent).toBe("cap:estatistica:prova-a");
    expect(b.parent).toBe("cap:estatistica:prova-b");
    expect(b.question?.nickname).toBe("ANPEC:2027:estatistica-b:1");
    expect(b.question?.answerLatex).toBe("25");
    expect(plan.filter((node) => node.parent === b.ref)).toEqual([]);
    expect(plan.filter((node) => node.parent === a.ref).map((node) => node.chave)).toHaveLength(5);
    expect(new Set(plan.map((node) => node.ref)).size).toBe(plan.length);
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

  it("dá referência própria a cada anexo, mesmo com dois na mesma página (as tabelas t e F do exame de 2005)", () => {
    const anexo = (titulo: string) => ({ titulo, paginas: [21], latex: "\\begin{tabular}{c}x\\end{tabular}" });
    const t: Transcricao = { ...FIXTURE, capitulos: [{ ...FIXTURE.capitulos[0]!, anexos: [anexo("Tabela t"), anexo("Tabela F")] }] };
    const refs = planAnpecProva(t).map((node) => node.ref);
    expect(new Set(refs).size).toBe(refs.length);
    expect(refs.filter((ref) => ref.includes(":anexo:"))).toHaveLength(2);
  });

  it("conta questões, subquestões, numéricas e anuladas por prova", () => {
    expect(countProvas(FIXTURE)[0]).toMatchObject({ prova: "Macroeconomia", questoes: 2, subquestoes: 5, numericas: 1, anuladas: 1, semResposta: 0 });
  });
});

describe("figuras do enunciado (recorte do PDF do ano)", () => {
  const PAGE = new Map([[6, { width: 600, height: 800 }]]);
  const withFigure = (enunciado: string, caixa: [number, number, number, number], extra: object = {}): Transcricao => ({
    ...FIXTURE,
    capitulos: [
      {
        ...FIXTURE.capitulos[0]!,
        questoes: [{ ...FIXTURE.capitulos[0]!.questoes[1]!, enunciado, figuras: [{ pagina: 6, caixa, ...extra }] }],
      },
    ],
  });
  const question = (t: Transcricao, opts = { pageSizes: PAGE }) =>
    planAnpecProva(t, opts).find((node) => node.ref === "q:ANPEC:2027:macroeconomia:3")!;

  it("normaliza a caixa em pontos para frações da página e guarda legenda, tipo e a largura relativa ao texto", () => {
    const node = question(withFigure("Veja o gráfico:\n\n[[figura:1]]\n\nCalcule.", [60, 80, 360, 480], { legenda: "Mercado de leite", tipo: "vetor" }));
    expect(node.figures).toEqual([
      {
        marker: "[[figura:1]]",
        pageNumber: 6,
        box: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
        widthFraction: 0.63,
        caption: "Mercado de leite",
        kind: "vector",
      },
    ]);
    expect(node.question?.statementLatex).toBe("Veja o gráfico:\n\n[[figura:1]]\n\nCalcule.");
  });

  it("põe a marca no fim do enunciado quando ele não diz onde a figura entra, e o recorte padrão é de imagem", () => {
    const node = question(withFigure("Considere o gráfico.", [0, 0, 300, 400]));
    expect(node.question?.statementLatex).toBe(`Considere o gráfico.\n\n${figureMarker(1)}`);
    expect(node.figures[0]?.kind).toBe("raster");
    expect(node.figures[0]?.caption).toBeNull();
  });

  it("leva a figura que é de um item para o item (a árvore do jogo no item 1), sem pôr nada na questão-pai", () => {
    const base = FIXTURE.capitulos[0]!.questoes[0]!;
    const t: Transcricao = {
      ...FIXTURE,
      capitulos: [
        {
          ...FIXTURE.capitulos[0]!,
          questoes: [
            {
              ...base,
              itens: base.itens.map((item) =>
                item.indice === 1 ? { ...item, texto: `${item.texto}\n\n[[figura:1]]`, figuras: [{ pagina: 6, caixa: [60, 80, 360, 480], tipo: "imagem" }] } : item,
              ),
            },
          ],
        },
      ],
    };
    const nodes = planAnpecProva(t, { pageSizes: PAGE });
    expect(nodes.find((n) => n.ref === "q:ANPEC:2027:macroeconomia:2")?.figures).toEqual([]);
    const item = nodes.find((n) => n.ref === "q:ANPEC:2027:macroeconomia:2:1")!;
    expect(item.figures).toHaveLength(1);
    expect(item.figures[0]?.marker).toBe("[[figura:1]]");
    expect(item.question?.statementLatex).toContain("[[figura:1]]");
  });

  it("recusa caixa fora da página, vazia ou de página sem tamanho medido", () => {
    expect(() => question(withFigure("x", [0, 0, 700, 100]))).toThrow(/caixa da figura 1 inválida/);
    expect(() => question(withFigure("x", [50, 50, 50, 100]))).toThrow(/inválida/);
    expect(() => question(withFigure("x", [0, 0, 10, 10]), { pageSizes: new Map() })).toThrow(/sem o tamanho da página 6/);
  });

  it("troca as marcas pelo LaTeX das figuras e não deixa marca nem figura sobrando", () => {
    expect(placeFigures("a [[figura:1]] b [[figura:2]]", ["\\F1", "\\F2"])).toBe("a \\F1 b \\F2");
    expect(() => placeFigures("sem marca", ["\\F1"])).toThrow(/não tem a marca/);
    expect(() => placeFigures("a [[figura:1]] [[figura:2]]", ["\\F1"])).toThrow(/sem figura correspondente/);
  });

  it("nenhuma transcrição leva marca de figura à mostra no enunciado final dos itens", () => {
    for (const node of planAnpecProva(FIXTURE)) expect(node.figures).toEqual([]);
  });
});

/** As transcrições reais dos exames que estão nesta máquina (um `transcricao.json` por ano): a forma do gabarito e o LaTeX sem problema. */
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const YEARS = existsSync(ROOT)
  ? readdirSync(ROOT).filter((dir) => /^\d{4}$/.test(dir) && existsSync(path.join(ROOT, dir, "transcricao.json")))
  : [];
describe.skipIf(YEARS.length === 0).each(YEARS)("transcrição do Exame ANPEC %s", (year) => {
  const real = JSON.parse(readFileSync(path.join(ROOT, year, "transcricao.json"), "utf8")) as Transcricao;

  // O exame tem 10 ou 15 questões objetivas por prova (a de Estatística de 2022 ainda trouxe a prova B, como seção do capítulo), o mesmo número em todas.
  const PER_PROVA = real.capitulos[0]!.questoes.filter((q) => q.tipo !== "discursiva").length;

  it("tem 10 ou 15 questões objetivas por prova", () => {
    expect([10, 15]).toContain(PER_PROVA);
  });

  // A Resposta vem só do gabarito oficial (ADR 0025): fica vazia exatamente onde o `gabarito.json` do ano não traz valor
  // (quesito em branco no gabarito, como em 1998) ou em todo o exame, nos anos sem gabarito (1990 a 1992: `semGabarito` na
  // transcrição). Nunca se deduz.
  const semGabarito = real.semGabarito === true;
  const gabaritoFile = path.join(ROOT, year, "rascunho", "gabarito.json");
  const gabarito = !semGabarito && existsSync(gabaritoFile)
    ? (JSON.parse(readFileSync(gabaritoFile, "utf8")) as { gabarito: Record<string, Record<string, { valores: string[] }>> }).gabarito
    : null;
  const semValorNoGabarito = (slug: string, numero: number, indice: number): boolean =>
    semGabarito || (gabarito !== null && (gabarito[slug]?.[String(numero)]?.valores[indice] ?? "") === "");

  it("é do ano certo e tem as cinco provas na ordem oficial, o número de questões objetivas de cada uma, e Resposta vazia só onde o gabarito não traz valor", () => {
    expect(String(real.ano)).toBe(year);
    // 1990 também não tem a prova de Estatística
    const oficiais = ["Macroeconomia", "Estatística", "Economia Brasileira", "Matemática", "Microeconomia"];
    expect(real.capitulos.map((c) => c.prova)).toEqual(year === "1990" ? oficiais.filter((p) => p !== "Estatística") : oficiais);
    if (semGabarito) for (const row of countProvas(real)) expect(row.respostasPreenchidas).toBe(0);
    for (const cap of real.capitulos) {
      const vazias = cap.questoes
        .filter((q) => q.tipo !== "discursiva")
        .flatMap((q) => (q.tipo === "numerica" ? (q.resposta === "" ? [[q.numero, 0] as const] : []) : q.itens.filter((i) => i.resposta === "").map((i) => [q.numero, i.indice] as const)));
      expect(vazias.filter(([numero, indice]) => !semValorNoGabarito(cap.slug, numero, indice))).toEqual([]);
      const groups = new Map<string, number>();
      for (const q of cap.questoes.filter((q) => q.tipo !== "discursiva")) groups.set(q.secao ?? "", (groups.get(q.secao ?? "") ?? 0) + 1);
      // Economia Brasileira tem 10 objetivas em alguns anos (2001), 15 nos demais, e só discursivas nos exames antigos (1993 a 1996).
      expect([...groups.values()].every((n) => (cap.slug === "economia-brasileira" ? [10, 15].includes(n) : n === PER_PROVA))).toBe(true);
      const onlyEssays = cap.slug === "economia-brasileira" && groups.size === 0 && cap.questoes.length > 0 && cap.questoes.every((q) => q.tipo === "discursiva");
      expect(groups.size).toBe(onlyEssays ? 0 : cap.slug === "estatistica" && year === "2022" ? 2 : 1);
      for (const q of cap.questoes) {
        if (q.tipo === "vf") expect(q.itens.every((i) => ["V", "F", "Anulado"].includes(i.resposta) || (i.resposta === "" && semValorNoGabarito(cap.slug, q.numero, i.indice)))).toBe(true);
        if (q.tipo === "numerica") expect(q.resposta === "" ? semValorNoGabarito(cap.slug, q.numero, 0) : /^(\d\d|Anulado)$/.test(q.resposta)).toBe(true);
      }
    }
  });

  it("não repete a chave de nenhuma questão nem subquestão", () => {
    const keys = real.capitulos.flatMap((c) => c.questoes.flatMap((q) => [q.chave, ...q.itens.map((i) => `${q.chave}:${i.indice}`)]));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("não deixa `\\fbox{?}` nem LaTeX com problema óbvio", () => {
    const texts = real.capitulos.flatMap((c) => c.questoes.flatMap((q) => [q.enunciado, ...q.itens.map((i) => i.texto)]));
    expect(texts.filter((t) => t.includes("\\fbox{?}"))).toEqual([]);
    const bad = texts.map((t) => [latexProblem(t), t.slice(0, 50)] as const).filter(([problem]) => problem !== null);
    expect(bad).toEqual([]);
  });
});
