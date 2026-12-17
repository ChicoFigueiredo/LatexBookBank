import { describe, expect, it } from "vitest";

import { planAnpecProva, type Transcricao } from "@modules/scan/domain/anpec-prova-plan";
import {
  bookVerdict,
  copyProblem,
  copiedBlock,
  creditLine,
  figureNamesIn,
  groupByChave,
  mergeCopiedSolution,
  orphanKeys,
  pageLabel,
  planResolution,
  withoutCopiedSolution,
  type EntradaResolucao,
  type Resolucoes,
} from "@modules/scan/domain/anpec-resolucoes";

const anchor = (page: number) => ({ ativo: "pdf-do-livro", publicacao: "pub-do-livro", pagina: page, x: 0.1, y: 0.2, w: 0.8, h: 0.3 });

const entrada = (chave: string, over: Partial<EntradaResolucao> = {}): EntradaResolucao => ({
  chave,
  livro: "3383",
  titulo: "Questões ANPEC: Estatística 2006–2015",
  edicao: "5ª ed.",
  publicacaoId: "pub-do-livro",
  paginas: [35, 36],
  latex: "Falsa. A densidade marginal vem de $f_X(x)=\\int f(x,y)\\,dy$.",
  veredito: "F",
  ancoras: [anchor(35)],
  origem: "3383:2006.1:3",
  ...over,
});

describe("crédito e marca", () => {
  it("escreve a página do PDF e escapa o título do livro", () => {
    expect(pageLabel([])).toBe("");
    expect(pageLabel([35])).toBe("p. 35");
    expect(pageLabel([36, 35, 37])).toBe("pp. 35–37");
    const credit = creditLine(entrada("ANPEC:2006:estatistica:1:0", { titulo: "Questões 100% ANPEC_1" }));
    expect(credit).toContain("Questões 100\\% ANPEC\\_1, 5ª ed., pp. 35–36");
    expect(credit.startsWith("\\textit{")).toBe(true);
  });

  it("junta o outro livro que traz o mesmo texto no crédito, sem repetir o trecho", () => {
    const credit = creditLine(entrada("k", { tambem: [{ livro: "2684", titulo: "Questões ANPEC: Estatística", edicao: "2ª ed.", paginas: [202], origem: "x" }] }));
    expect(credit).toContain("também em Questões ANPEC: Estatística, 2ª ed., p. 202");
  });

  it("o bloco começa pela marca de comentário (some na página), depois o crédito e o texto como está", () => {
    const block = copiedBlock(entrada("k"), 2);
    expect(block.split("\n")[0]).toBe("% [resolucao-copiada:3383:2]");
    expect(block.endsWith("$f_X(x)=\\int f(x,y)\\,dy$.")).toBe(true);
  });
});

describe("junção (nunca substitui)", () => {
  const blockA = copiedBlock(entrada("k"), 1);
  const blockB = copiedBlock(entrada("k", { livro: "2684", titulo: "Questões ANPEC: Estatística", edicao: "2ª ed." }), 1);

  it("mantém o que a pessoa escreveu e põe os trechos copiados depois", () => {
    const merged = mergeCopiedSolution("Resolução minha.", [blockA, blockB]);
    expect(merged.startsWith("Resolução minha.")).toBe(true);
    expect(merged.indexOf("resolucao-copiada:3383")).toBeGreaterThan(merged.indexOf("Resolução minha."));
    expect(merged.indexOf("resolucao-copiada:2684")).toBeGreaterThan(merged.indexOf("resolucao-copiada:3383"));
  });

  it("rodar de novo troca os trechos copiados e não duplica", () => {
    const once = mergeCopiedSolution("", [blockA, blockB]);
    expect(mergeCopiedSolution(once, [blockA, blockB])).toBe(once);
    const onlyOne = mergeCopiedSolution(once, [blockA]);
    expect(onlyOne).not.toContain("resolucao-copiada:2684");
    expect(onlyOne).toContain("resolucao-copiada:3383");
  });

  it("a resolução nossa (lbr) fica depois das copiadas e sobrevive a uma nova cópia", () => {
    const ours = "% [resolucao-lbr]\nNossa resolução.";
    const merged = mergeCopiedSolution(`${ours}`, [blockA]);
    expect(merged.indexOf("resolucao-copiada:3383")).toBeLessThan(merged.indexOf("% [resolucao-lbr]"));
    const again = mergeCopiedSolution(merged, [blockB]);
    expect(again).toContain("Nossa resolução.");
    expect(again).not.toContain("resolucao-copiada:3383");
  });

  it("desfazer a cópia deixa só o que não é cópia", () => {
    const merged = mergeCopiedSolution("Minha.", [blockA]);
    expect(withoutCopiedSolution(merged)).toBe("Minha.");
    expect(withoutCopiedSolution(mergeCopiedSolution("", [blockA]))).toBe("");
  });
});

describe("planResolution: o gabarito prevalece, o livro só preenche o vazio", () => {
  const item = { isItem: true, acceptsBookAnswer: true };

  it("sem entrada, o plano é vazio", () => {
    const plan = planResolution([], { ...item, answer: "V" });
    expect(plan.blocks).toEqual([]);
    expect(plan.tags).toEqual([]);
    expect(plan.bookAnswer).toBeNull();
  });

  it("gabarito igual ao livro: copia, marca a tag do livro e não mexe na Resposta", () => {
    const plan = planResolution([entrada("k")], { ...item, answer: "F" });
    expect(plan.tags).toEqual(["resolucao-do-livro"]);
    expect(plan.bookAnswer).toBeNull();
    expect(plan.solutionLatex).toContain("resolucao-copiada:3383");
  });

  it("gabarito contra o livro: copia assim mesmo, vai à revisão e a Resposta continua a do gabarito", () => {
    const plan = planResolution([entrada("k")], { ...item, answer: "V" });
    expect(plan.tags).toEqual(["resolucao-do-livro", "resolucao-revisar"]);
    expect(plan.bookAnswer).toBeNull();
    expect(plan.reviewReasons[0]).toContain("o livro diz F e o gabarito diz V");
  });

  it("item anulado não ganha Resposta do livro nem vai à revisão por divergência", () => {
    const plan = planResolution([entrada("k")], { ...item, answer: "Anulado" });
    expect(plan.bookAnswer).toBeNull();
    expect(plan.tags).toEqual(["resolucao-do-livro"]);
  });

  it("sem Resposta no gabarito, o veredito do livro vira a Resposta, com a tag de origem", () => {
    const plan = planResolution([entrada("k")], { ...item, answer: "" });
    expect(plan.bookAnswer).toBe("F");
    expect(plan.tags).toEqual(["resolucao-do-livro", "resposta-do-livro"]);
  });

  it("dois livros que concordam dão a Resposta; que discordam, não dão e vão à revisão", () => {
    const agree = [entrada("k"), entrada("k", { livro: "2684", latex: "Falso. Outro texto." })];
    expect(planResolution(agree, { ...item, answer: "" }).bookAnswer).toBe("F");
    const clash = [entrada("k"), entrada("k", { livro: "2684", veredito: "V", latex: "Verdadeiro. Outro texto." })];
    const plan = planResolution(clash, { ...item, answer: "" });
    expect(plan.bookAnswer).toBeNull();
    expect(plan.tags).toContain("resolucao-revisar");
    expect(bookVerdict(clash).conflict).toBe(true);
  });

  it("veredito anulado pela conferência com o anexo dos autores: a Resolução entra, a Resposta não (exame sem gabarito)", () => {
    const anulado = entrada("k", { veredito: null, vereditoTexto: "V", anexo: "F" });
    const plan = planResolution([anulado], { ...item, answer: "" });
    expect(plan.blocks).toHaveLength(1);
    expect(plan.bookAnswer).toBeNull();
    expect(plan.tags).toEqual(["resolucao-do-livro"]);
    expect(plan.reviewReasons).toEqual([]);
    // com o veredito confirmado pelo anexo, a Resposta vem do livro (e só de item sem Resposta)
    expect(planResolution([entrada("k", { veredito: "V", anexo: "V" })], { ...item, answer: "" }).bookAnswer).toBe("V");
    expect(planResolution([entrada("k", { veredito: "V", anexo: "V" })], { ...item, answer: "F" }).bookAnswer).toBeNull();
  });

  it("trecho sem veredito, questão numérica ou discursiva: nunca dá Resposta", () => {
    expect(planResolution([entrada("k", { veredito: null })], { ...item, answer: "" }).bookAnswer).toBeNull();
    expect(planResolution([entrada("k")], { isItem: true, acceptsBookAnswer: false, answer: "" }).bookAnswer).toBeNull();
    expect(planResolution([entrada("k")], { isItem: false, acceptsBookAnswer: false, answer: "" }).bookAnswer).toBeNull();
  });

  it("símbolo ilegível herdado do livro vai à revisão", () => {
    const plan = planResolution([entrada("k", { latex: "Falso. Veja \\fbox{?} no modelo." })], { ...item, answer: "F" });
    expect(plan.tags).toContain("resolucao-revisar");
  });

  it("numera os trechos de cada livro, junta as âncoras sem repetir e cita as figuras do livro", () => {
    const entradas = [
      entrada("k", { latex: "A \\includegraphics[width=3cm]{figura-p309-62773fe5.pdf}", ancoras: [anchor(35), anchor(35)] }),
      entrada("k", { latex: "B", ancoras: [anchor(35), anchor(36)] }),
    ];
    const plan = planResolution(entradas, { ...item, answer: "F" });
    expect(plan.blocks.map((block) => block.split("\n")[0])).toEqual(["% [resolucao-copiada:3383:1]", "% [resolucao-copiada:3383:2]"]);
    expect(plan.anchors.map((a) => a.pagina)).toEqual([35, 36]);
    expect(plan.figures).toEqual([{ name: "figura-p309-62773fe5.pdf", publicacaoId: "pub-do-livro" }]);
    expect(figureNamesIn("\\includegraphics{a.png} \\includegraphics[x=1]{a.png}")).toEqual(["a.png"]);
  });
});

describe("copyProblem: o que o livro leu mas o pdflatex não compilaria não é copiado", () => {
  it("aceita o texto normal, a tabela com & e a matemática", () => {
    expect(copyProblem("Falso. Veja $\\frac{a}{b}$ e \\begin{tabular}{cc} a & b \\\\ \\end{tabular}.")).toBeNull();
    expect(copyProblem("R\\$ 5{,}00 e 10\\% \\& cia.")).toBeNull();
  });

  it.each([
    ["letra grega solta", "Note que NX(ε,Y)", "caractere solto"],
    ["& fora de tabela", "4 & 4 & 8 \\\\", "& fora de tabela"],
    ["\\frac sem o segundo argumento", "$R = \\frac{\\sum_{i}(y_{i})^{2}}$", "frac"],
    ["$ sem fechar", "Falso. $x = 2", "$"],
  ])("recusa %s", (_name, latex, part) => {
    expect(copyProblem(latex)).toContain(part);
  });

  it("o trecho recusado não entra na Resolução; o item vai à revisão com o motivo", () => {
    const plan = planResolution([entrada("k", { latex: "Falso. NX(ε,Y)" }), entrada("k", { livro: "2684", latex: "Falso. Texto bom." })], { isItem: true, acceptsBookAnswer: true, answer: "F" });
    expect(plan.solutionLatex).toContain("Texto bom.");
    expect(plan.solutionLatex).not.toContain("ε");
    expect(plan.tags).toContain("resolucao-revisar");
    expect(plan.rejected).toHaveLength(1);
    const only = planResolution([entrada("k", { latex: "Falso. NX(ε,Y)" })], { isItem: true, acceptsBookAnswer: true, answer: "" });
    expect(only.blocks).toEqual([]);
    expect(only.tags).toEqual(["resolucao-revisar"]);
    expect(only.bookAnswer).toBeNull();
  });
});

const item = (indice: number, resposta: string) => ({ indice, letra: "abcde"[indice]!, rotulo: `(${indice})`, texto: `Afirmação ${indice}.`, resposta, tags: [] as string[] });

const PROVA = (semGabarito: boolean): Transcricao => ({
  ano: 2007,
  banca: "ANPEC",
  ...(semGabarito ? { semGabarito: true } : {}),
  capitulos: [
    {
      ordem: 1,
      prova: "Estatística",
      slug: "estatistica",
      paginas: [1, 9],
      anexos: [],
      questoes: [
        {
          numero: 1,
          secao: null,
          prova: "estatistica",
          chave: "ANPEC:2007:estatistica:1",
          paginas: [2],
          tipo: "vf",
          enunciado: "Julgue:",
          itens: [item(0, semGabarito ? "" : "V"), item(1, semGabarito ? "" : "V"), item(2, semGabarito ? "" : "F")],
          resposta: "",
          tags: [],
        },
        { numero: 2, secao: null, prova: "estatistica", chave: "ANPEC:2007:estatistica:2", paginas: [3], tipo: "numerica", enunciado: "Calcule.", itens: [], resposta: semGabarito ? "" : "07", tags: [] },
      ],
    },
  ],
});

const RESOLUCOES: Resolucoes = {
  ano: 2007,
  entradas: [
    entrada("ANPEC:2007:estatistica:1:0", { veredito: "V", latex: "Verdadeiro. Item zero." }),
    entrada("ANPEC:2007:estatistica:1:1", { veredito: "F", latex: "Falso. Item um." }),
    entrada("ANPEC:2007:estatistica:1", { veredito: null, latex: "Texto geral da questão." }),
    entrada("ANPEC:2007:estatistica:2", { veredito: null, latex: "A conta é $3+4$." }),
    entrada("ANPEC:2007:estatistica:9:0", { latex: "Questão que a prova não tem." }),
  ],
};

describe("planAnpecProva com as resoluções dos livros", () => {
  it("sem resoluções, o plano é o de antes: Resolução vazia e sem âncora SOLUTION", () => {
    const plan = planAnpecProva(PROVA(false));
    expect(plan.every((node) => node.question === null || node.question.solutionLatex === "")).toBe(true);
    expect(plan.every((node) => node.resolution.anchors.length === 0)).toBe(true);
  });

  it("com gabarito: copia item a item, a Resposta é a do gabarito e a divergência vai à revisão", () => {
    const plan = planAnpecProva(PROVA(false), { resolucoes: RESOLUCOES });
    const byChave = (chave: string) => plan.find((node) => node.chave === chave)!;
    const zero = byChave("ANPEC:2007:estatistica:1:0");
    expect(zero.question!.answerLatex).toBe("V");
    expect(zero.question!.solutionLatex).toContain("Verdadeiro. Item zero.");
    expect(zero.tags.map((tag) => tag.name)).toEqual(expect.arrayContaining(["resolucao-do-livro"]));
    expect(zero.tags.map((tag) => tag.name)).not.toContain("resolucao-revisar");
    const one = byChave("ANPEC:2007:estatistica:1:1");
    expect(one.question!.answerLatex).toBe("V"); // gabarito V, livro F: nada muda
    expect(one.tags.map((tag) => tag.name)).toEqual(expect.arrayContaining(["resolucao-do-livro", "resolucao-revisar"]));
    const two = byChave("ANPEC:2007:estatistica:1:2");
    expect(two.question!.solutionLatex).toBe("");
    expect(byChave("ANPEC:2007:estatistica:1").question!.solutionLatex).toContain("Texto geral da questão.");
    expect(byChave("ANPEC:2007:estatistica:2").question!.answerLatex).toBe("07");
    expect(byChave("ANPEC:2007:estatistica:2").question!.solutionLatex).toContain("A conta é $3+4$.");
  });

  it("ano sem gabarito: a Resposta do livro entra só onde o livro resolve, com a tag de origem", () => {
    const plan = planAnpecProva(PROVA(true), { resolucoes: RESOLUCOES });
    const answers = plan.filter((node) => node.chave?.startsWith("ANPEC:2007:estatistica:1:")).map((node) => node.question!.answerLatex);
    expect(answers).toEqual(["V", "F", ""]);
    const zero = plan.find((node) => node.chave === "ANPEC:2007:estatistica:1:0")!;
    expect(zero.tags.map((tag) => tag.name)).toContain("resposta-do-livro");
    expect(plan.find((node) => node.chave === "ANPEC:2007:estatistica:2")!.question!.answerLatex).toBe("");
  });

  it("diz quais chaves do JSON não têm questão na transcrição", () => {
    const plan = planAnpecProva(PROVA(false), { resolucoes: RESOLUCOES });
    const known = new Set(plan.map((node) => node.chave).filter((chave): chave is string => chave !== null));
    expect(orphanKeys(RESOLUCOES, known)).toEqual(["ANPEC:2007:estatistica:9:0"]);
    expect(groupByChave(RESOLUCOES).get("ANPEC:2007:estatistica:1:0")).toHaveLength(1);
  });
});
