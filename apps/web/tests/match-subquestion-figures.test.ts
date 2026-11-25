import { describe, expect, it } from "vitest";

import {
  FigureMatchService,
  figureMatchKey,
  matchSubquestionFigures,
  type AnswerPlan,
  type FigureMatchCache,
  type FigureMatchCandidate,
  type FigureMatcher,
  type FigureMatchRequest,
  type FigureMatchStore,
} from "@modules/questions/application/match-subquestion-figures";
import { figureFileOf, type FigurePairing } from "@modules/questions/domain/subquestion-figure-pairing";

/**
 * O caso de uso do emparelhamento, com um modelo falso: o que ele faz com o que a IA diz — só o
 * emparelhamento completo e confiante vale, o resto fica como está.
 */

const F = (hash: string) => `\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{figura-p99-${hash}.pdf}\n\\end{figure}`;
const colunas = `Determine o conjunto imagem. a) c) b) d)\n\n${["00000001", "00000002", "00000003", "00000004"].map(F).join("\n\n")}`;

/** O modelo falso: responde o que o teste mandar, e conta quantas vezes foi chamado. */
class FakeMatcher implements FigureMatcher {
  readonly requests: FigureMatchRequest[] = [];
  constructor(private readonly reply: (request: FigureMatchRequest) => FigurePairing | null | Error) {}
  async match(request: FigureMatchRequest): Promise<FigurePairing | null> {
    this.requests.push(request);
    const answer = this.reply(request);
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

const pairing = (confidence: number, ...figures: number[]): FigurePairing => ({
  pairs: figures.map((figure, index) => ({ letter: String.fromCharCode(97 + index), figure })),
  confidence,
});

class MemoryCache implements FigureMatchCache {
  readonly map = new Map<string, FigurePairing>();
  saves = 0;
  get = (key: string) => this.map.get(key);
  set = (key: string, value: FigurePairing) => void this.map.set(key, value);
  async save() {
    this.saves++;
  }
}

class MemoryStore implements FigureMatchStore {
  readonly restructured: { nodeId: string; parts: readonly { originalLabel: string; statementLatex: string }[]; tags: readonly string[]; note: string }[] = [];
  readonly answers: { nodeId: string; plan: AnswerPlan }[] = [];
  constructor(private readonly list: readonly FigureMatchCandidate[]) {}
  async publicationTitle() {
    return "Livro";
  }
  async candidates() {
    return this.list;
  }
  async applyRestructure(candidate: FigureMatchCandidate, plan: Parameters<FigureMatchStore["applyRestructure"]>[1]) {
    this.restructured.push({ nodeId: candidate.nodeId, parts: plan.restructure.parts, tags: plan.marks?.tags ?? [], note: plan.marks?.note ?? "" });
  }
  async applyAnswers(candidate: FigureMatchCandidate, plan: AnswerPlan) {
    this.answers.push({ nodeId: candidate.nodeId, plan });
  }
}

let sequence = 0;
function candidate(over: Partial<FigureMatchCandidate> & { statement?: string; answer?: string }): FigureMatchCandidate {
  sequence++;
  return {
    publicationId: "p1",
    nodeId: `n${sequence}`,
    questionId: `q${sequence}`,
    originalLabel: String(sequence),
    tags: ["subquestoes-revisar"],
    input: { type: "DISCURSIVE", statementLatex: over.statement ?? colunas, answerLatex: over.answer ?? "", solutionLatex: "", options: [] },
    children: over.children ?? [],
    reviewNote: over.reviewNote ?? null,
  };
}

async function run(list: readonly FigureMatchCandidate[], matcher: FigureMatcher, options: { apply: boolean; cache?: MemoryCache } = { apply: true }) {
  const store = new MemoryStore(list);
  const cache = options.cache ?? new MemoryCache();
  const report = await matchSubquestionFigures({ store, matcher: new FigureMatchService(matcher, cache) }, { publicationIds: ["p1"], apply: options.apply });
  return { store, cache, report };
}

describe("o enunciado (a questão ainda não tem filhas)", () => {
  it("emparelhamento completo e confiante: cria as filhas com a figura da letra e tira a revisão", async () => {
    // a→2, b→4, c→1, d→3
    const matcher = new FakeMatcher(() => pairing(0.95, 2, 4, 1, 3));
    const { store, report, cache } = await run([candidate({})], matcher);

    expect(report.errors).toEqual([]);
    expect(report.publications[0]).toMatchObject({ reviewTagged: 1, figureRelated: 1, asked: 1, resolved: 1, cleared: 1, denied: 0 });
    expect(report.entries[0]).toMatchObject({ scenario: "statement", outcome: "resolved" });

    const done = store.restructured[0];
    expect(done?.parts.map((part) => part.originalLabel)).toEqual(["a)", "b)", "c)", "d)"]);
    expect(done?.parts.map((part) => figureFileOf(part.statementLatex))).toEqual([
      "figura-p99-00000002.pdf",
      "figura-p99-00000004.pdf",
      "figura-p99-00000001.pdf",
      "figura-p99-00000003.pdf",
    ]);
    // O motivo na revisão diz o que a IA emparelhou; a tag de revisão não volta (só a de reestruturação).
    expect(done?.tags).toEqual(["subquestoes-auto"]);
    expect(done?.note).toContain("a→2, b→4, c→1, d→3");
    // A IA recebeu o texto como as figuras aparecem nele: o arquivo de cada uma, na ordem.
    expect(matcher.requests[0]?.files).toEqual([1, 2, 3, 4].map((n) => `figura-p99-0000000${n}.pdf`));
    expect(matcher.requests[0]?.layout.letters).toEqual(["a", "c", "b", "d"]);
    expect(cache.saves).toBe(1);
  });

  it("confiança baixa: fica como está", async () => {
    const { store, report } = await run([candidate({})], new FakeMatcher(() => pairing(0.5, 2, 4, 1, 3)));
    expect(report.publications[0]).toMatchObject({ asked: 1, denied: 1, resolved: 0 });
    expect(report.entries[0]?.outcome).toBe("denied");
    expect(store.restructured).toEqual([]);
  });

  it("figuras em número diferente do de letras: a IA nem é chamada", async () => {
    const dois = `Determine x nos casos: a) c) b) d)\n\n${F("00000001")}\n\n${F("00000002")}`;
    const matcher = new FakeMatcher(() => pairing(1, 1, 2, 3, 4));
    const { report } = await run([candidate({ statement: dois })], matcher);
    expect(matcher.requests).toEqual([]);
    expect(report.publications[0]).toMatchObject({ figureRelated: 1, countMismatch: 1, asked: 0, resolved: 0 });
    expect(report.entries[0]?.outcome).toBe("skipped");
  });

  it("a questão que está para revisão por outro motivo não é tocada", async () => {
    const vf = candidate({ statement: "Julgue:\n\na) um\n\nb) dois", answer: "V F" });
    const matcher = new FakeMatcher(() => pairing(1, 1, 2));
    const { report } = await run([vf], matcher);
    expect(matcher.requests).toEqual([]);
    expect(report.publications[0]).toMatchObject({ reviewTagged: 1, figureRelated: 0 });
    expect(report.entries[0]).toMatchObject({ scenario: "other", outcome: "skipped" });
  });

  it("a lista de alternativas que são figuras não é subquestão: a IA nem é chamada", async () => {
    const alternativas = `Assinale a correta: a) b) c) d)\n\n${["1", "2", "3", "4"].map((n) => F(`0000000${n}`)).join("\n\n")}`;
    const matcher = new FakeMatcher(() => pairing(1, 1, 2, 3, 4));
    const { report } = await run([candidate({ statement: alternativas, answer: "c" })], matcher);
    expect(matcher.requests).toEqual([]);
    expect(report.publications[0]).toMatchObject({ figureRelated: 0 });
  });

  it("falha do modelo (rede, formato): fica como está e não vai para o cache", async () => {
    const down = await run([candidate({})], new FakeMatcher(() => new Error("conexão recusada")));
    expect(down.report.entries[0]).toMatchObject({ outcome: "unavailable", detail: "conexão recusada" });
    expect(down.cache.map.size).toBe(0);

    const garbage = await run([candidate({})], new FakeMatcher(() => null));
    expect(garbage.report.entries[0]?.outcome).toBe("unavailable");
    expect(garbage.report.publications[0]).toMatchObject({ unavailable: 1, resolved: 0 });
  });

  it("a mesma questão, no cache, não paga a IA de novo; o texto que mudou pede outra", async () => {
    const matcher = new FakeMatcher(() => pairing(0.9, 2, 4, 1, 3));
    const one = candidate({});
    const first = await run([one], matcher);
    expect(matcher.requests).toHaveLength(1);

    const second = await run([one], matcher, { apply: true, cache: first.cache });
    expect(matcher.requests).toHaveLength(1);
    expect(second.report.publications[0]).toMatchObject({ asked: 1, cached: 1, resolved: 1 });

    expect(figureMatchKey("q", "statement", "a")).not.toBe(figureMatchKey("q", "statement", "b"));
    expect(figureMatchKey("q", "statement", "a")).not.toBe(figureMatchKey("q", "answer", "a"));
  });

  it("o ensaio (sem apply) pergunta à IA mas não escreve", async () => {
    const { store, report } = await run([candidate({})], new FakeMatcher(() => pairing(0.9, 2, 4, 1, 3)), { apply: false });
    expect(report.publications[0]).toMatchObject({ resolved: 1 });
    expect(store.restructured).toEqual([]);
  });

  it("enunciado e resposta com figuras sem dono: a IA emparelha as duas partes", async () => {
    const answer = `a)\n\nc)\n\nb)\n\nd)\n\n${["1", "2", "3", "4"].map((n) => F(`aaaaaaa${n}`)).join("\n\n")}`;
    const matcher = new FakeMatcher((request) => (request.part === "statement" ? pairing(0.9, 2, 4, 1, 3) : pairing(0.9, 1, 3, 2, 4)));
    const { store, report } = await run([candidate({ answer })], matcher);
    expect(matcher.requests.map((request) => request.part)).toEqual(["statement", "answer"]);
    expect(report.entries[0]).toMatchObject({ outcome: "resolved" });
    expect(report.entries[0]?.parts).toHaveLength(2);
    expect(store.restructured[0]?.tags).toEqual(["subquestoes-auto"]);
  });

  it("a resposta que não tem como casar depois de resolvido o enunciado: nem pergunta pelo enunciado", async () => {
    const answer = `a)\n\nb)\n\nc)\n\nd)\n\n${F("aaaaaaa1")}`;
    const matcher = new FakeMatcher(() => pairing(1, 2, 4, 1, 3));
    const { report } = await run([candidate({ answer })], matcher);
    expect(matcher.requests).toEqual([]);
    expect(report.entries[0]).toMatchObject({ outcome: "skipped" });
  });
});

describe("a resposta (a questão já tem filhas)", () => {
  const enunciado = "Esboce o gráfico de cada função:";
  const resposta = `a)\n\nc)\n\nb)\n\n${["1", "2", "3"].map((n) => F(`bbbbbbb${n}`)).join("\n\n")}`;
  const filhas = ["a)", "b)", "c)"].map((label, index) => ({ questionId: `f${index}`, originalLabel: label, answerLatex: "" }));
  const nota = "Correção das subquestões: 3 subquestões criadas. A revisar: a resposta tem rótulos sem texto e 3 figura(s) que não casam com eles";

  it("move cada figura da resposta para a resposta da filha da letra", async () => {
    // a→1, b→3, c→2
    const matcher = new FakeMatcher(() => pairing(0.9, 1, 3, 2));
    const { store, report } = await run([candidate({ statement: enunciado, answer: resposta, children: filhas, reviewNote: nota })], matcher);
    expect(report.entries[0]).toMatchObject({ scenario: "answer", outcome: "resolved" });
    expect(report.publications[0]).toMatchObject({ resolved: 1, cleared: 1 });

    const plan = store.answers[0]?.plan;
    expect(plan?.childAnswers.map((child) => [child.questionId, figureFileOf(child.answerLatex)])).toEqual([
      ["f0", "figura-p99-bbbbbbb1.pdf"],
      ["f1", "figura-p99-bbbbbbb3.pdf"],
      ["f2", "figura-p99-bbbbbbb2.pdf"],
    ]);
    expect(plan?.parentAnswer).toBe("");
    // Nada mais a revisar: só a tag de reestruturação, e o motivo diz o que a IA emparelhou.
    expect(plan?.marks.tags).toEqual(["subquestoes-auto"]);
    expect(plan?.marks.invalid).toBe(false);
    expect(plan?.marks.note).toContain("a→1, b→3, c→2");
  });

  it("revisão por outro motivo (V/F por posição, etc.) não é tocada", async () => {
    const matcher = new FakeMatcher(() => pairing(1, 1, 2, 3));
    const { report } = await run([candidate({ statement: enunciado, answer: resposta, children: filhas, reviewNote: "A revisar: a resposta é V/F por posição" })], matcher);
    expect(matcher.requests).toEqual([]);
    expect(report.entries[0]?.scenario).toBe("other");
  });

  it("filha que já tem resposta, ou letras que não são as das filhas: fica como está", async () => {
    const matcher = new FakeMatcher(() => pairing(1, 1, 2, 3));
    const comResposta = filhas.map((filha, index) => (index === 0 ? { ...filha, answerLatex: "x" } : filha));
    const outras = filhas.slice(0, 2);
    const { report } = await run(
      [
        candidate({ statement: enunciado, answer: resposta, children: comResposta, reviewNote: nota }),
        candidate({ statement: enunciado, answer: resposta, children: outras, reviewNote: nota }),
      ],
      matcher,
    );
    expect(matcher.requests).toEqual([]);
    expect(report.entries.map((entry) => entry.outcome)).toEqual(["skipped", "skipped"]);
  });

  it("confiança baixa: fica como está", async () => {
    const { store, report } = await run(
      [candidate({ statement: enunciado, answer: resposta, children: filhas, reviewNote: nota })],
      new FakeMatcher(() => pairing(0.4, 1, 3, 2)),
    );
    expect(report.entries[0]?.outcome).toBe("denied");
    expect(store.answers).toEqual([]);
  });
});
