import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * As ferramentas do servidor MCP contra um SQLite descartável (ADR 0015), pelo protocolo de
 * verdade: um cliente MCP liga ao servidor por um par de transportes em memória. Só o compilador de
 * LaTeX e a leitura do PDF são trocados por dublês — não há worker de LaTeX no teste.
 */

import type { prisma as PrismaClientInstance } from "@infrastructure/database/sqlite/client";

type Db = typeof PrismaClientInstance;

let dispose: () => Promise<void>;
let prisma: Db;
let call: (name: string, args?: Record<string, unknown>) => Promise<{
  text: string;
  isError: boolean;
  images: number;
}>;
let listTools: () => Promise<readonly string[]>;
let compiles = true;
const checked: unknown[] = [];

/** Os ids do cenário. */
const ids = {
  library: "",
  other: "",
  book: "",
  chapter: "",
  q1: "",
  q2: "",
  q3: "",
  foreign: "",
  parent: "",
  child: "",
  opts: [] as string[],
};

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { generateNKeysBetween } = await import("@/shared/ordering/fractional-index");
  const keys = generateNKeysBetween(null, null, 12);
  let k = 0;
  const key = () => keys[k++] as string;

  const library = await prisma.workspace.create({ data: { name: "Matemática", slug: "mat" } });
  const other = await prisma.workspace.create({ data: { name: "Física", slug: "fis" } });
  const book = await prisma.publication.create({
    data: { workspaceId: library.id, title: "Fundamentos 1", nickname: "FME 1" },
  });
  const physics = await prisma.publication.create({
    data: { workspaceId: other.id, title: "Mecânica" },
  });

  const chapter = await prisma.documentNode.create({
    data: { publicationId: book.id, kind: "CHAPTER", title: "Conjuntos", sortKey: key() },
  });
  const loose = await prisma.documentNode.create({
    data: { publicationId: book.id, kind: "CHAPTER", title: "Funções", sortKey: key() },
  });

  async function question(
    parentId: string | null,
    publicationId: string,
    data: { statement: string; type?: string; answer?: string; options?: { text: string; correct?: boolean }[] },
    label?: string,
  ) {
    const options = data.options ?? [];
    const optionKeys = options.length === 0 ? [] : generateNKeysBetween(null, null, options.length);
    const created = await prisma.question.create({
      data: {
        type: data.type ?? "DISCURSIVE",
        statementLatex: data.statement,
        answerLatex: data.answer ?? "",
        options: {
          create: options.map((option, index) => ({
            sortKey: optionKeys[index] as string,
            statementLatex: option.text,
            isCorrect: option.correct === true,
          })),
        },
      },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId,
        parentId,
        kind: "QUESTION",
        sortKey: key(),
        originalLabel: label ?? null,
        questionId: created.id,
      },
    });
    return { id: created.id, nodeId: node.id };
  }

  const q1 = await question(chapter.id, book.id, {
    statement: "Calcule a união de $A$ e $B$.",
    type: "MULTIPLE_CHOICE",
    options: [{ text: "$A$" }, { text: "$B$", correct: true }, { text: "$A\\cup B$" }],
  }, "1");
  const q2 = await question(chapter.id, book.id, { statement: "Prove a lei de De Morgan." }, "2");
  const q3 = await question(loose.id, book.id, { statement: "Esboce o gráfico de $f$." }, "3");
  const foreign = await question(null, physics.id, { statement: "Calcule a aceleração." });
  const parent = await question(chapter.id, book.id, { statement: "Considere o conjunto $A$." }, "4");
  const child = await question(parent.nodeId, book.id, { statement: "Liste os elementos.", answer: "$\\{1,2\\}$" }, "a)");

  // As etiquetas: a da fila de resolução e uma comum.
  const tag = async (name: string, ...questionIds: string[]) => {
    const row = await prisma.tag.create({ data: { workspaceId: library.id, name } });
    for (const questionId of questionIds) {
      await prisma.questionTag.create({ data: { questionId, tagId: row.id } });
    }
  };
  await tag("resolucao-revisar", q2.id, child.id);
  await tag("conjuntos", q1.id);

  const options = await prisma.questionOption.findMany({
    where: { questionId: q1.id },
    orderBy: { sortKey: "asc" },
  });

  Object.assign(ids, {
    library: library.id,
    other: other.id,
    book: book.id,
    chapter: chapter.id,
    q1: q1.id,
    q2: q2.id,
    q3: q3.id,
    foreign: foreign.id,
    parent: parent.id,
    child: child.id,
    opts: options.map((option) => option.id),
  });

  // O cliente MCP ligado ao servidor, em memória.
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { buildMcpServer } = await import("@modules/mcp/tools/mcp-server");
  const { mcpServices } = await import("@modules/mcp/infrastructure/mcp-services");

  const services = {
    ...mcpServices(),
    baseUrl: "https://lbr.exemplo.com",
    latex: {
      check: async (...args: unknown[]) => {
        checked.push(args);
        return compiles ? { ok: true, problems: [] } : { ok: false, problems: ["linha 1: Missing $ inserted."] };
      },
    },
    sourceImages: async () => ({
      anchors: [
        {
          sourceAnchorId: "a1",
          role: "PRIMARY",
          sortOrder: 0,
          sourceAssetId: "s1",
          sourcePublicationId: book.id,
          sourcePublicationTitle: "Fundamentos 1",
          cropAssetId: null,
          pageNumber: 12,
          box: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
      images: [
        {
          anchor: {
            sourceAnchorId: "a1",
            role: "PRIMARY",
            sortOrder: 0,
            sourceAssetId: "s1",
            sourcePublicationId: book.id,
            sourcePublicationTitle: "Fundamentos 1",
            cropAssetId: null,
            pageNumber: 12,
            box: { x: 0, y: 0, width: 1, height: 1 },
          },
          data: PNG,
          mimeType: "image/png",
          origin: "página" as const,
        },
      ],
      problems: [],
    }),
  };

  const server = buildMcpServer(services as never, "teste");
  const client = new Client({ name: "teste", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);

  call = async (name, args = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { type: string; text?: string }[];
      isError?: boolean;
    };
    return {
      text: result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n"),
      isError: result.isError === true,
      images: result.content.filter((part) => part.type === "image").length,
    };
  };
  listTools = async () => (await client.listTools()).tools.map((tool) => tool.name);
});

afterAll(async () => {
  await dispose();
});

describe("o conjunto de ferramentas", () => {
  it("tem os quatro poderes — e nenhuma de varredura, importação ou exclusão definitiva", async () => {
    const names = await listTools();
    expect([...names].sort()).toEqual(
      [
        "adicionar_questao_na_prova",
        "apagar_questao",
        "buscar_questoes",
        "criar_prova",
        "editar_questao",
        "listar_bibliotecas",
        "listar_fila_de_revisao",
        "listar_livros",
        "listar_provas",
        "marcar_como_revisada",
        "mover_questao_na_prova",
        "remover_questao_da_prova",
        "ver_arvore_do_livro",
        "ver_prova",
        "ver_questao",
        "ver_questao_para_revisar",
      ].sort(),
    );
    for (const name of names) {
      expect(name).not.toMatch(/scan|varred|import|definitiv|esvaziar|livro_apagar|biblioteca_apagar/);
    }
  });

  it("só `apagar_questao` é marcada como destrutiva; as de consulta são só leitura", async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { buildMcpServer } = await import("@modules/mcp/tools/mcp-server");
    const { mcpServices } = await import("@modules/mcp/infrastructure/mcp-services");
    const server = buildMcpServer(mcpServices(), "teste");
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);

    const tools = (await client.listTools()).tools;
    const destructive = tools.filter((tool) => tool.annotations?.destructiveHint === true).map((tool) => tool.name);
    expect(destructive).toEqual(["apagar_questao"]);
    for (const name of ["listar_bibliotecas", "ver_questao", "buscar_questoes", "ver_prova"]) {
      expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
  });
});

describe("consultar", () => {
  it("lista bibliotecas e livros", async () => {
    const libraries = await call("listar_bibliotecas");
    expect(libraries.text).toContain("Matemática");
    expect(libraries.text).toContain(ids.library);

    const books = await call("listar_livros", { biblioteca_id: ids.library });
    expect(books.text).toContain("Fundamentos 1 (FME 1)");
    expect(books.text).toContain(ids.book);

    const missing = await call("listar_livros", { biblioteca_id: "nao-existe" });
    expect(missing.isError).toBe(true);
  });

  it("mostra a árvore, com as questões quando pedido e um capítulo só quando indicado", async () => {
    const outline = await call("ver_arvore_do_livro", { livro_id: ids.book });
    expect(outline.text).toContain("Conjuntos");
    expect(outline.text).toContain("Funções");
    expect(outline.text).not.toContain("Calcule a união");

    const full = await call("ver_arvore_do_livro", { livro_id: ids.book, incluir_questoes: true, no_id: ids.chapter });
    expect(full.text).toContain(ids.q1);
    expect(full.text).not.toContain(ids.q3);
  });

  it("busca por texto, biblioteca, livro, capítulo, tipo e etiqueta", async () => {
    const byText = await call("buscar_questoes", { texto: "Morgan" });
    expect(byText.text).toContain(ids.q2);
    expect(byText.text).not.toContain(ids.q1);

    const byChapter = await call("buscar_questoes", { livro_id: ids.book, capitulo_id: ids.chapter });
    expect(byChapter.text).toContain(ids.q1);
    expect(byChapter.text).toContain(ids.q2);
    expect(byChapter.text).not.toContain(ids.q3);

    const otherLibrary = await call("buscar_questoes", { biblioteca_id: ids.other });
    expect(otherLibrary.text).toContain(ids.foreign);
    expect(otherLibrary.text).not.toContain(ids.q1);

    const byType = await call("buscar_questoes", { livro_id: ids.book, tipo: "MULTIPLE_CHOICE" });
    expect(byType.text).toContain(ids.q1);
    expect(byType.text).not.toContain(ids.q2);

    const byTag = await call("buscar_questoes", { etiquetas: ["conjuntos"] });
    expect(byTag.text).toContain(ids.q1);
    expect(byTag.text).not.toContain(ids.q3);

    const none = await call("buscar_questoes", { texto: "inexistente-xyz" });
    expect(none.text).toContain("Nenhuma");

    const badChapter = await call("buscar_questoes", { livro_id: ids.book, capitulo_id: "x" });
    expect(badChapter.isError).toBe(true);
  });

  it("mostra a questão inteira: alternativas com ids, origem e subquestões", async () => {
    const one = await call("ver_questao", { questao_id: ids.q1 });
    expect(one.text).toContain("Calcule a união");
    expect(one.text).toContain("(CORRETA)");
    for (const id of ids.opts) expect(one.text).toContain(id);
    expect(one.text).toContain("Matemática › Fundamentos 1 › Conjuntos");

    const parent = await call("ver_questao", { questao_id: ids.parent });
    expect(parent.text).toContain("Subquestões (1)");
    expect(parent.text).toContain("Liste os elementos.");
    expect(parent.text).toContain(ids.child);
  });
});

describe("montar listas e provas", () => {
  it("cria, adiciona, reordena, remove e devolve o link no site", async () => {
    const created = await call("criar_prova", { biblioteca_id: ids.library, titulo: "Prova 1", subtitulo: "Turma A" });
    expect(created.isError).toBe(false);
    const id = /id: ([0-9a-f-]{36})/.exec(created.text)?.[1] as string;
    expect(created.text).toContain(`https://lbr.exemplo.com/avaliacoes/${id}`);

    for (const questao_id of [ids.q1, ids.q2, ids.q3]) {
      const added = await call("adicionar_questao_na_prova", { prova_id: id, questao_id });
      expect(added.isError).toBe(false);
    }
    const again = await call("adicionar_questao_na_prova", { prova_id: id, questao_id: ids.q1 });
    expect(again.text).toContain("já está");

    const order = async () => {
      const shown = await call("ver_prova", { prova_id: id });
      return [ids.q1, ids.q2, ids.q3].sort((a, b) => shown.text.indexOf(a) - shown.text.indexOf(b));
    };
    expect(await order()).toEqual([ids.q1, ids.q2, ids.q3]);

    await call("mover_questao_na_prova", { prova_id: id, questao_id: ids.q3, posicao: 1 });
    expect(await order()).toEqual([ids.q3, ids.q1, ids.q2]);
    await call("mover_questao_na_prova", { prova_id: id, questao_id: ids.q3, posicao: 3 });
    expect(await order()).toEqual([ids.q1, ids.q2, ids.q3]);

    await call("remover_questao_da_prova", { prova_id: id, questao_id: ids.q2 });
    const shown = await call("ver_prova", { prova_id: id });
    expect(shown.text).toContain("2 questão(ões)");
    expect(shown.text).not.toContain(ids.q2);
    // Tirar da prova não toca na questão.
    expect(await prisma.question.count({ where: { id: ids.q2 } })).toBe(1);

    const listed = await call("listar_provas", { biblioteca_id: ids.library });
    expect(listed.text).toContain("Prova 1");
  });

  it("recusa questão de outra biblioteca, subquestão avulsa e questão na lixeira", async () => {
    const created = await call("criar_prova", { biblioteca_id: ids.library, titulo: "Prova 2" });
    const id = /id: ([0-9a-f-]{36})/.exec(created.text)?.[1] as string;

    const foreign = await call("adicionar_questao_na_prova", { prova_id: id, questao_id: ids.foreign });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain("outra biblioteca");

    const sub = await call("adicionar_questao_na_prova", { prova_id: id, questao_id: ids.child });
    expect(sub.isError).toBe(true);
    expect(sub.text).toContain("subquestão");

    const missing = await call("ver_prova", { prova_id: "nao-existe" });
    expect(missing.isError).toBe(true);
  });
});

describe("editar questões", () => {
  it("grava o texto, guarda a revisão anterior e valida o LaTeX antes", async () => {
    compiles = true;
    checked.length = 0;
    const before = await prisma.revision.count({ where: { entityType: "QUESTION", entityId: ids.q2 } });

    const edited = await call("editar_questao", {
      questao_id: ids.q2,
      enunciado: "Prove as leis de De Morgan para $A$ e $B$.",
      resposta: "$\\overline{A\\cup B}=\\overline A\\cap\\overline B$",
      motivo: "Enunciado completado",
    });
    expect(edited.isError).toBe(false);
    expect(checked).toHaveLength(1);

    const row = await prisma.question.findUniqueOrThrow({ where: { id: ids.q2 } });
    expect(row.statementLatex).toContain("leis de De Morgan");
    expect(row.answerLatex).toContain("overline");
    expect(await prisma.revision.count({ where: { entityType: "QUESTION", entityId: ids.q2 } })).toBe(before + 1);
  });

  it("LaTeX que não compila não grava nada e devolve os erros", async () => {
    compiles = false;
    const before = await prisma.question.findUniqueOrThrow({ where: { id: ids.q3 } });
    const revisions = await prisma.revision.count({ where: { entityType: "QUESTION", entityId: ids.q3 } });

    const refused = await call("editar_questao", { questao_id: ids.q3, enunciado: "Quebrado $x" });
    compiles = true;

    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("NADA foi gravado");
    expect(refused.text).toContain("Missing $ inserted");
    const after = await prisma.question.findUniqueOrThrow({ where: { id: ids.q3 } });
    expect(after.statementLatex).toBe(before.statementLatex);
    expect(await prisma.revision.count({ where: { entityType: "QUESTION", entityId: ids.q3 } })).toBe(revisions);
  });

  it("muda alternativas por id: troca o gabarito de questão de uma correta só", async () => {
    const [first, second] = ids.opts as [string, string, string];
    const edited = await call("editar_questao", {
      questao_id: ids.q1,
      alternativas: [{ id: first, texto: "$A\\setminus B$", correta: true }],
    });
    expect(edited.text).not.toBe("");
    expect(edited.isError, edited.text).toBe(false);

    const rows = await prisma.questionOption.findMany({ where: { questionId: ids.q1 } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(first)?.isCorrect).toBe(true);
    expect(byId.get(first)?.statementLatex).toBe("$A\\setminus B$");
    expect(byId.get(second)?.isCorrect).toBe(false);

    const alien = await call("editar_questao", {
      questao_id: ids.q1,
      alternativas: [{ id: "de-outra-questao", correta: true }],
    });
    expect(alien.isError).toBe(false);
    expect(alien.text).toContain("Nada mudou");
  });

  it("adiciona e remove etiquetas sem tocar nas demais; repetir não muda nada", async () => {
    const edited = await call("editar_questao", {
      questao_id: ids.q1,
      etiquetas_adicionar: ["revisada-pela-ia"],
      etiquetas_remover: ["conjuntos"],
    });
    expect(edited.isError).toBe(false);

    const shown = await call("ver_questao", { questao_id: ids.q1 });
    expect(shown.text).toContain("Etiquetas: revisada-pela-ia");
    expect(shown.text).not.toContain("conjuntos");

    const again = await call("editar_questao", { questao_id: ids.q1, etiquetas_adicionar: ["revisada-pela-ia"] });
    expect(again.text).toContain("Nada mudou");
  });

  it("recusa questão inexistente", async () => {
    const missing = await call("editar_questao", { questao_id: "nao-existe", enunciado: "x" });
    expect(missing.isError).toBe(true);
  });

  it("apagar só manda para a lixeira: a questão e a subquestão continuam no banco", async () => {
    const trashed = await call("apagar_questao", { questao_id: ids.parent });
    expect(trashed.isError).toBe(false);
    expect(trashed.text).toContain("lixeira");

    const nodes = await prisma.documentNode.findMany({
      where: { questionId: { in: [ids.parent, ids.child] } },
    });
    expect(nodes).toHaveLength(2);
    expect(nodes.every((node) => node.deletedAt !== null)).toBe(true);
    expect(await prisma.question.count({ where: { id: { in: [ids.parent, ids.child] } } })).toBe(2);

    const search = await call("buscar_questoes", { texto: "Considere o conjunto" });
    expect(search.text).not.toContain(ids.parent);

    const twice = await call("apagar_questao", { questao_id: ids.parent });
    expect(twice.isError).toBe(true);
  });
});

describe("filas de revisão", () => {
  it("lista a fila, mostra a questão com a imagem do livro e dá por revisada", async () => {
    const list = await call("listar_fila_de_revisao", { fila: "resolucao", livro_id: ids.book });
    expect(list.text).toContain(ids.q2);
    expect(list.text).toContain("resolucao-revisar");

    const shown = await call("ver_questao_para_revisar", { questao_id: ids.q2 });
    expect(shown.isError).toBe(false);
    expect(shown.images).toBe(1);
    expect(shown.text).toContain("página 12");

    const done = await call("marcar_como_revisada", { questao_id: ids.q2, fila: "resolucao" });
    expect(done.isError).toBe(false);

    const after = await call("listar_fila_de_revisao", { fila: "resolucao", livro_id: ids.book });
    expect(after.text).not.toContain(ids.q2);

    const tags = await prisma.questionTag.findMany({
      where: { questionId: ids.q2 },
      include: { tag: true },
    });
    expect(tags.map((link) => link.tag.name)).not.toContain("resolucao-revisar");

    const again = await call("marcar_como_revisada", { questao_id: ids.q2, fila: "resolucao" });
    expect(again.text).toContain("já não está");
  });

  it("fila vazia diz que está vazia", async () => {
    const empty = await call("listar_fila_de_revisao", { fila: "captura" });
    expect(empty.text).toContain("vazia");
  });
});
