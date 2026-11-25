import { PDFDocument, rgb } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { correctSubquestions } from "@modules/questions/application/correct-subquestions";
import { FigureMatchService, matchSubquestionFigures, type FigureMatcher } from "@modules/questions/application/match-subquestion-figures";
import { figureFileOf, type FigurePairing } from "@modules/questions/domain/subquestion-figure-pairing";
import type { AgentRequest, AgentResult, AiProvider, StorageProvider } from "@/shared/ports";

import type { PrismaClient } from "@/generated/prisma/client";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

/**
 * O emparelhamento das figuras contra um banco de verdade, com um modelo falso: a correção marca a
 * questão que não soube dividir, o emparelhamento a resolve, e o que a IA não resolve fica como
 * está. E o emparelhador de visão com um PDF de verdade e um provedor falso: o que ele mostra e
 * pergunta ao modelo.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
});

afterAll(async () => {
  await dispose();
});

const F = (hash: string, page = 1) => `\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{figura-p${page}-${hash}.pdf}\n\\end{figure}`;
const HASHES = ["11111111", "22222222", "33333333", "44444444"];
const colunas = `Determine o conjunto imagem. a) c) b) d)\n\n${HASHES.map((hash) => F(hash)).join("\n\n")}`;

let sequence = 0;

async function livro(questoes: readonly { label: string; statement: string; answer?: string }[]) {
  sequence += 1;
  const workspace = await prisma.workspace.create({ data: { name: `Fig ${sequence}`, slug: `fig-${sequence}` } });
  const publication = await prisma.publication.create({ data: { workspaceId: workspace.id, title: `Livro ${sequence}` } });
  const source = await prisma.asset.create({
    data: { workspaceId: workspace.id, publicationId: publication.id, kind: "SOURCE_PDF", storageKey: `k${sequence}`, mimeType: "application/pdf", originalFilename: "x.pdf", sha256: `sha${sequence}`, sizeBytes: 1 },
  });
  const nodes: Record<string, { nodeId: string; questionId: string }> = {};
  let key = 0;
  for (const questao of questoes) {
    key += 1;
    const anchor = await prisma.sourceAnchor.create({
      data: { publicationId: publication.id, sourceAssetId: source.id, pageNumber: 1, xNormalized: 0.1, yNormalized: 0.1 * key, widthNormalized: 0.8, heightNormalized: 0.3, extractionMethod: "scan:test@1" },
    });
    const question = await prisma.question.create({
      data: { type: "DISCURSIVE", statementLatex: questao.statement, answerLatex: questao.answer ?? "", sourceAnchorId: anchor.id },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: publication.id,
        kind: "QUESTION",
        originalLabel: questao.label,
        sortKey: `k${String(key).padStart(3, "0")}`,
        questionId: question.id,
        sourceAnchorId: anchor.id,
        anchors: { create: { sourceAnchorId: anchor.id, sortOrder: 0, role: "PRIMARY" } },
      },
    });
    nodes[questao.label] = { nodeId: node.id, questionId: question.id };
  }
  return { workspace, publication, source, nodes };
}

const tagsOf = async (questionId: string) =>
  (await prisma.questionTag.findMany({ where: { questionId }, select: { tag: { select: { name: true } } } })).map((link) => link.tag.name).sort();

/** A correção que o acervo já recebeu: o divisor marca o que não soube dividir. */
async function marcar(publicationId: string) {
  const { PrismaSubquestionCorrection } = await import("@modules/questions/infrastructure/prisma-subquestion-correction");
  const report = await correctSubquestions({ store: new PrismaSubquestionCorrection("Correção") }, { publicationIds: [publicationId], apply: true });
  expect(report.errors).toEqual([]);
}

const pairing = (confidence: number, ...figures: number[]): FigurePairing => ({
  pairs: figures.map((figure, index) => ({ letter: String.fromCharCode(97 + index), figure })),
  confidence,
});

async function rodar(publicationId: string, matcher: FigureMatcher, apply = true) {
  const { PrismaFigureMatching } = await import("@modules/questions/infrastructure/prisma-figure-matching");
  const { JsonFigureMatchCache } = await import("@modules/questions/infrastructure/json-figure-match-cache");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cache = new JsonFigureMatchCache(join(mkdtempSync(join(tmpdir(), "lbb-figcache-")), "cache.json"));
  return matchSubquestionFigures({ store: new PrismaFigureMatching(), matcher: new FigureMatchService(matcher, cache) }, { publicationIds: [publicationId], apply });
}

describe("o emparelhamento, ponta a ponta no banco", () => {
  it("o enunciado: a questão que o divisor marcou ganha as filhas com a figura da letra e perde a revisão", async () => {
    const { publication, nodes } = await livro([{ label: "159", statement: colunas }]);
    await marcar(publication.id);

    const pai = nodes["159"]!;
    expect(await tagsOf(pai.questionId)).toEqual(["subquestoes-revisar"]);
    expect((await prisma.question.findUniqueOrThrow({ where: { id: pai.questionId } })).validationStatus).toBe("INVALID");
    expect(await prisma.documentNode.count({ where: { parentId: pai.nodeId, kind: "QUESTION" } })).toBe(0);

    const report = await rodar(publication.id, { match: async () => pairing(0.92, 2, 4, 1, 3) });
    expect(report.errors).toEqual([]);
    expect(report.publications[0]).toMatchObject({ reviewTagged: 1, figureRelated: 1, asked: 1, resolved: 1, cleared: 1 });

    const filhas = await prisma.documentNode.findMany({
      where: { parentId: pai.nodeId, kind: "QUESTION" },
      orderBy: { sortKey: "asc" },
      select: { originalLabel: true, question: { select: { statementLatex: true } } },
    });
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)", "d)"]);
    // a→2, b→4, c→1, d→3: a figura da letra é o texto da subquestão.
    expect(filhas.map((filha) => figureFileOf(filha.question?.statementLatex ?? ""))).toEqual(["22222222", "44444444", "11111111", "33333333"].map((hash) => `figura-p1-${hash}.pdf`));

    const question = await prisma.question.findUniqueOrThrow({ where: { id: pai.questionId } });
    expect(question.statementLatex).toBe("Determine o conjunto imagem.");
    expect(question.validationStatus).not.toBe("INVALID");
    expect(await tagsOf(pai.questionId)).toEqual(["subquestoes-auto"]);

    const revisoes = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: pai.questionId }, orderBy: { revisionNumber: "asc" } });
    expect(revisoes.at(-1)?.summary).toContain("Emparelhamento das figuras");
    expect(revisoes.at(-1)?.summary).toContain("a→2, b→4, c→1, d→3");

    // Rodar de novo: já não é candidata.
    const again = await rodar(publication.id, { match: async () => { throw new Error("não devia perguntar"); } });
    expect(again.publications[0]).toMatchObject({ reviewTagged: 0, asked: 0 });
  });

  it("o ensaio e a confiança baixa não escrevem nada, e a marca de revisão fica", async () => {
    const { publication, nodes } = await livro([{ label: "160", statement: colunas }]);
    await marcar(publication.id);

    const dry = await rodar(publication.id, { match: async () => pairing(0.95, 2, 4, 1, 3) }, false);
    expect(dry.publications[0]).toMatchObject({ resolved: 1 });
    const unsure = await rodar(publication.id, { match: async () => pairing(0.3, 2, 4, 1, 3) });
    expect(unsure.publications[0]).toMatchObject({ denied: 1, resolved: 0 });

    expect(await prisma.documentNode.count({ where: { parentId: nodes["160"]!.nodeId, kind: "QUESTION" } })).toBe(0);
    expect(await tagsOf(nodes["160"]!.questionId)).toEqual(["subquestoes-revisar"]);
  });

  it("a resposta: a questão já dividida recebe em cada filha a figura da letra, e perde a revisão", async () => {
    const resposta = `a)\n\nc)\n\nb)\n\n${["aaaaaaa1", "aaaaaaa2", "aaaaaaa3"].map((hash) => F(hash)).join("\n\n")}`;
    const { publication, nodes } = await livro([
      { label: "42", statement: "Esboce o gráfico de:\n\na) $f$\n\nb) $g$\n\nc) $h$", answer: resposta },
    ]);
    // O divisor divide o enunciado e deixa a resposta inteira no pai, marcada para revisão.
    await marcar(publication.id);
    const pai = nodes["42"]!;
    expect(await prisma.documentNode.count({ where: { parentId: pai.nodeId, kind: "QUESTION" } })).toBe(3);
    expect(await tagsOf(pai.questionId)).toEqual(["subquestoes-auto", "subquestoes-revisar"]);

    // a→1, b→3, c→2
    const report = await rodar(publication.id, { match: async () => pairing(0.9, 1, 3, 2) });
    expect(report.errors).toEqual([]);
    expect(report.entries[0]).toMatchObject({ scenario: "answer", outcome: "resolved" });

    const filhas = await prisma.documentNode.findMany({
      where: { parentId: pai.nodeId, kind: "QUESTION" },
      orderBy: { sortKey: "asc" },
      select: { originalLabel: true, question: { select: { answerLatex: true, validationStatus: true } } },
    });
    expect(filhas.map((filha) => [filha.originalLabel, figureFileOf(filha.question?.answerLatex ?? "")])).toEqual([
      ["a)", "figura-p1-aaaaaaa1.pdf"],
      ["b)", "figura-p1-aaaaaaa3.pdf"],
      ["c)", "figura-p1-aaaaaaa2.pdf"],
    ]);
    const question = await prisma.question.findUniqueOrThrow({ where: { id: pai.questionId } });
    expect(question.answerLatex).toBe("");
    expect(question.validationStatus).not.toBe("INVALID");
    expect(await tagsOf(pai.questionId)).toEqual(["subquestoes-auto"]);
    const revisao = (await prisma.revision.findMany({ where: { entityId: pai.questionId }, orderBy: { revisionNumber: "desc" }, take: 1 }))[0];
    expect(revisao?.summary).toContain("a→1, b→3, c→2");
    // O antes está no snapshot: a resposta inteira, ainda no pai.
    expect(JSON.parse(revisao?.snapshotJson ?? "{}").answerLatex).toContain("a)");
  });
});

/* ------------------------------------------------------------------------------------------------
 * O emparelhador de visão: o que mostra e pergunta ao modelo
 * ---------------------------------------------------------------------------------------------- */

describe("VisionFigureMatcher", () => {
  async function pdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    // Cinza em vez de página em branco: um recorte em branco nunca vai à IA (`BlankRegionError`).
    doc.addPage([600, 800]).drawRectangle({ x: 0, y: 0, width: 600, height: 800, color: rgb(0.6, 0.6, 0.6) });
    return new Uint8Array(await doc.save());
  }

  function storageOf(content: Uint8Array): StorageProvider {
    return {
      put: async () => { throw new Error("não usado"); },
      get: async () => ({ content, mimeType: "application/pdf", sizeBytes: content.length }),
      exists: async () => true,
      delete: async () => undefined,
    };
  }

  class FakeProvider implements AiProvider {
    readonly id = "fake";
    readonly requests: AgentRequest[] = [];
    constructor(private readonly text: string) {}
    async listModels() {
      return [];
    }
    async run(request: AgentRequest): Promise<AgentResult> {
      this.requests.push(request);
      return { text: this.text } as AgentResult;
    }
  }

  async function cena(withAnchors: boolean) {
    const { publication, source, nodes } = await livro([{ label: "1", statement: colunas }]);
    const node = nodes["1"]!;
    if (withAnchors) {
      for (const [index, hash] of HASHES.entries()) {
        const crop = await prisma.asset.create({
          data: { workspaceId: source.workspaceId, publicationId: publication.id, kind: "CROP", storageKey: `crop-${sequence}-${index}`, mimeType: "application/pdf", originalFilename: "figura-p1.pdf", sha256: `${hash}${"0".repeat(56)}`, sizeBytes: 1 },
        });
        const anchor = await prisma.sourceAnchor.create({
          data: {
            publicationId: publication.id,
            sourceAssetId: source.id,
            pageNumber: 1,
            xNormalized: 0.1 + (index % 2) * 0.4,
            yNormalized: 0.2 + Math.floor(index / 2) * 0.15,
            widthNormalized: 0.3,
            heightNormalized: 0.1,
            cropAssetId: crop.id,
            extractionMethod: "scan:test@1",
          },
        });
        await prisma.documentNodeAnchor.create({ data: { documentNodeId: node.nodeId, sourceAnchorId: anchor.id, sortOrder: index + 1, role: "ILLUSTRATION" } });
      }
    }
    return { node, source };
  }

  const request = (nodeId: string) => ({
    nodeId,
    part: "statement" as const,
    layout: { letters: ["a", "c", "b", "d"], figures: HASHES.map((hash) => F(hash)) },
    files: HASHES.map((hash) => `figura-p1-${hash}.pdf`),
  });

  it("mostra a página com as figuras numeradas, pergunta em JSON estrito e devolve só o emparelhamento", async () => {
    const { VisionFigureMatcher } = await import("@modules/scan/infrastructure/vision-figure-matcher");
    const { node } = await cena(true);
    const provider = new FakeProvider(JSON.stringify({ pares: [{ letra: "a", figura: 2 }, { letra: "b", figura: 4 }, { letra: "c", figura: 1 }, { letra: "d", figura: 3 }], confianca: 0.9 }));
    const shots: number[] = [];
    const matcher = new VisionFigureMatcher(provider, "modelo-falso", storageOf(await pdf()), { onSnapshot: (snapshot) => shots.push(snapshot.images.length) });

    const result = await matcher.match(request(node.nodeId));
    await matcher.close();

    expect(result?.pairs.map((pair) => `${pair.letter}${pair.figure}`)).toEqual(["a2", "b4", "c1", "d3"]);
    expect(shots).toEqual([1]);
    const sent = provider.requests[0];
    expect(sent?.model).toBe("modelo-falso");
    expect(sent?.temperature).toBe(0);
    const message = sent?.messages[0];
    const user = message?.role === "user" ? message : undefined;
    expect(user?.images?.length).toBe(1);
    expect(user?.images?.[0]?.mimeType).toBe("image/png");
    // O prompt manda emparelhar e proíbe transcrever; o schema só deixa responder com letras e figuras que existem.
    expect(user?.content).toContain("a), b), c), d)");
    expect(user?.content).toContain("NÃO transcreva");
    expect(JSON.stringify(sent?.jsonSchema?.schema)).toContain('"maximum":4');
  });

  it("resposta fora do formato ou que não fecha o emparelhamento: nada", async () => {
    const { VisionFigureMatcher } = await import("@modules/scan/infrastructure/vision-figure-matcher");
    const { node } = await cena(true);
    for (const text of ["não sei", JSON.stringify({ pares: [{ letra: "a", figura: 1 }, { letra: "b", figura: 1 }, { letra: "c", figura: 2 }, { letra: "d", figura: 3 }], confianca: 1 })]) {
      const matcher = new VisionFigureMatcher(new FakeProvider(text), "m", storageOf(await pdf()));
      expect(await matcher.match(request(node.nodeId))).toBeNull();
      await matcher.close();
    }
  });

  it("figura sem lugar na página: erro, e a IA não é chamada", async () => {
    const { VisionFigureMatcher } = await import("@modules/scan/infrastructure/vision-figure-matcher");
    const { node } = await cena(false);
    const provider = new FakeProvider("{}");
    const matcher = new VisionFigureMatcher(provider, "m", storageOf(await pdf()));
    await expect(matcher.match(request(node.nodeId))).rejects.toThrow(/sem lugar na página/);
    expect(provider.requests).toEqual([]);
    await matcher.close();
  });
});
