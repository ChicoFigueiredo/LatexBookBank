import { describe, expect, it } from "vitest";

import {
  toPortable,
  type RuntimeWorkspace,
} from "@modules/portability/application/export-workspace";
import {
  EMPTY_INDEX,
  toRuntime,
  type ExistingIndex,
} from "@modules/portability/application/import-workspace";
import { readArchive, writeArchive } from "@modules/portability/domain/portable-archive";

/** `sha256` de mentira, mas com a forma de um — o schema da v3 confere. */
const AA = "aa".repeat(32);
const BB = "bb".repeat(32);
const CC = "cc".repeat(32);

/**
 * As duas projeções, e o round-trip que as exercita juntas.
 *
 * O aceite da fase pede identidade — não semelhança. Um formato que perde um campo por caminho
 * perde o campo de todo mundo que exportou naquele dia, e a descoberta acontece meses depois,
 * quando alguém tenta restaurar.
 */

const runtime = (over: Partial<RuntimeWorkspace> = {}): RuntimeWorkspace => ({
  name: "Matemática Financeira",
  slug: "matematica-financeira",
  description: null,
  legacyId: null,
  legacySourcePath: null,
  assessments: [],
  templates: [],
  revisions: [],
  tags: [
    { name: "juros simples", kind: "TOPIC" },
    { name: "álgebra", kind: "SUBJECT" },
  ],
  publications: [
    {
      id: "uuid-pub-aaaa",
      title: "Juros e Descontos",
      subtitle: "3ª edição",
      publisher: "Cesgranrio",
      // A ficha catalográfica inteira. Ela **não atravessava**: o `.lbb` levava título, subtítulo
      // e editora, e o backup devolvia o livro sem ISBN, edição, volume, série nem autores — o
      // trabalho de quem cataloga, perdido no caminho de ida e volta que a tela chama de "a cópia".
      nickname: "JD 3",
      isbn: "978-85-357-0011-4",
      otherIdentifier: "CDD 332.8",
      edition: "3ª",
      editionYear: 2019,
      language: "pt-BR",
      series: "Concursos",
      volume: "2",
      notes: "exemplar anotado",
      authors: ["Iezzi, Gelson", "Murakami, Carlos"],
      publicationDate: "2019-03-01T00:00:00.000Z",
      captureProfileId: "book-v1",
      legacyId: 7,
      legacyUuid: "legacy-uuid-1",
      legacyUpdatedAt: "2020-01-02T03:04:05.000Z",
      metadataJson: '{"series":"concursos"}',
      assets: [
        { sha256: AA, kind: "COVER", mimeType: "image/jpeg", originalFilename: "capa.jpg", width: 600, height: 900, metadataJson: null },
        { sha256: BB, kind: "SOURCE_PDF", mimeType: "application/pdf", originalFilename: "jd3.pdf", width: null, height: null, metadataJson: null },
      ],
      coverAssetSha256: AA,
      sourcePdfAssetSha256: BB,
      nodes: [
        {
          id: "uuid-node-1",
          parentId: null,
          kind: "CHAPTER",
          title: "Juros Simples",
          slug: "juros-simples",
          sortKey: "a0",
          numberingStyle: "ROMAN",
          originalLabel: "I",
          legacyId: 100,
          deletedAt: null,
          question: null,
          bodyLatex: "Juros simples incidem só sobre o capital.",
          anchors: [
            {
              sha256: BB,
              cropSha256: CC,
              pageNumber: 12,
              box: { x: 0.1, y: 0.2, width: 0.8, height: 0.05 },
              rotation: 90,
              role: "PRIMARY",
              sourceText: "Capítulo I — Juros Simples",
              extractionMethod: "scan:book-v1@1",
              extractionModel: null,
              metadataJson: '{"itemKey":"k"}',
            },
          ],
        },
        {
          id: "uuid-node-2",
          parentId: "uuid-node-1",
          kind: "QUESTION",
          title: null,
          slug: null,
          sortKey: "a1",
          numberingStyle: "ARABIC",
          originalLabel: "1",
          legacyId: 101,
          deletedAt: "2026-09-01T12:00:00.000Z",
          bodyLatex: "",
          anchors: [],
          question: {
            id: "uuid-q-1",
            type: "MULTIPLE_CHOICE",
            nickname: "Montante à vista",
            statementLatex: "Um capital de \\SI{1000}{\\real} à taxa de 2\\%",
            solutionLatex: "M = C(1+it)",
            answerLatex: "\\SI{1060}{\\real}",
            complementLatex: "",
            originalLatex: null,
            instructionsLatex: null,
            shuffleSubquestions: false,
            boundToParent: false,
            difficulty: 2,
            year: 2014,
            board: "Cesgranrio",
            institution: null,
            role: null,
            roleLevel: null,
            publisher: null,
            videoUrl: null,
            status: "DRAFT",
            validationStatus: "VALID",
            legacyId: 101,
            tags: ["juros simples"],
            assets: [
              { sha256: CC, kind: "QUESTION_IMAGE", mimeType: "image/png", originalFilename: "fig3.png", width: 320, height: 200, metadataJson: null },
              { sha256: AA, kind: "ATTACHMENT", mimeType: "image/jpeg", originalFilename: null, width: null, height: null, metadataJson: '{"x":1}' },
            ],
            options: [
              {
                id: "uuid-o-1",
                sortKey: "a0",
                statementLatex: "\\SI{1020}{\\real}",
                solutionLatex: "",
                originalLatex: null,
                isCorrect: false,
                weight: null,
                legacyId: 1,
                legacyMarcacao: "a",
              },
              {
                id: "uuid-o-2",
                sortKey: "a1",
                statementLatex: "\\SI{1060}{\\real}",
                solutionLatex: "",
                originalLatex: null,
                isCorrect: true,
                weight: 1,
                legacyId: 2,
                legacyMarcacao: "b",
              },
            ],
          },
        },
      ],
    },
  ],
  ...over,
});

/** Runtime → portable → runtime, sem passar pelo zip: isola as projeções. */
const roundTrip = (source: RuntimeWorkspace) => toRuntime(toPortable(source)).workspace;

describe("runtime → portable", () => {
  it("os uuids de runtime **não** atravessam", () => {
    // Importar num workspace que já tem um deles seria colisão inventada, e mantê-los amarraria o
    // arquivo ao banco que o gerou.
    const portable = toPortable(runtime());
    const serialized = JSON.stringify(portable);

    expect(serialized).not.toContain("uuid-pub-aaaa");
    expect(serialized).not.toContain("uuid-q-1");
    expect(portable.publications[0]?.ref).toBe("pub-1");
  });

  it("`legacyId` e `legacyUuid` atravessam — são identidade de origem", () => {
    const portable = toPortable(runtime());

    expect(portable.publications[0]?.legacyId).toBe(7);
    expect(portable.publications[0]?.legacyUuid).toBe("legacy-uuid-1");
  });

  it("o pai vira `parentRef` dentro do arquivo", () => {
    const nodes = toPortable(runtime()).publications[0]?.nodes ?? [];

    expect(nodes[0]?.parentRef).toBeNull();
    expect(nodes[1]?.parentRef).toBe(nodes[0]?.ref);
  });

  it("duas exportações do mesmo workspace saem **iguais**", () => {
    // Um uuid novo por item funcionaria igual e impediria comparar dois arquivos para ver se algo
    // mudou.
    expect(JSON.stringify(toPortable(runtime()))).toBe(JSON.stringify(toPortable(runtime())));
  });

  it("tags e assets saem ordenados — a ordem do banco não é garantida", () => {
    const portable = toPortable(runtime());

    expect(portable.tags.map((tag) => tag.name)).toEqual(["álgebra", "juros simples"]);
    expect(portable.publications[0]?.nodes[1]?.question?.assets.map((asset) => asset.sha256)).toEqual([
      AA,
      CC,
    ]);
  });
});

describe("round-trip das projeções", () => {
  /**
   * A ficha catalográfica sobrevive ao backup.
   *
   * Este era o buraco: `toPortable` carregava título, subtítulo e editora, e o `.lbb` — que a tela
   * de importar chama de "a cópia" — devolvia o livro sem apelido, ISBN, edição, ano, idioma,
   * série, volume, notas nem autores. Quem exportasse uma biblioteca e a restaurasse recuperava os
   * textos das questões e perdia a catalogação inteira, que é o trabalho mais lento de todos.
   */
  it("preserva a ficha catalográfica inteira, autores inclusive", () => {
    const [livro] = roundTrip(runtime()).publications;

    expect(livro).toMatchObject({
      nickname: "JD 3",
      isbn: "978-85-357-0011-4",
      otherIdentifier: "CDD 332.8",
      edition: "3ª",
      editionYear: 2019,
      language: "pt-BR",
      series: "Concursos",
      volume: "2",
      notes: "exemplar anotado",
    });

    // Na ordem em que assinam: quem assina primeiro assina primeiro, e é dela que a estante tira
    // "Iezzi e outros".
    expect(livro?.authors).toEqual(["Iezzi, Gelson", "Murakami, Carlos"]);
  });

  it("**projetar o resultado de novo dá o mesmo arquivo**", () => {
    // A identidade que importa não é entre os dois runtimes: os ids mudam de propósito, e a
    // projeção ordena tags e assets. É entre os dois **portables** — se a ida e a volta não
    // perderam nada, projetar o resultado outra vez produz byte a byte o mesmo formato.
    const source = runtime();
    const first = toPortable(source);
    const second = toPortable(roundTrip(source));

    expect(second).toEqual(first);
  });

  it("nenhum campo some pelo caminho", () => {
    // A checagem grosseira que pega o esquecimento mais comum: um campo novo no runtime que
    // ninguém acrescentou à projeção some em silêncio, e só aparece meses depois.
    const source = runtime();
    const back = roundTrip(source);

    const keysOf = (value: unknown): string[] =>
      typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)])
        : [];

    const before = new Set(keysOf(source));
    for (const key of keysOf(back)) before.delete(key);

    expect([...before]).toEqual([]);
  });

  it("o gabarito sobrevive à ida e à volta", () => {
    const options = roundTrip(runtime()).publications[0]?.nodes[1]?.question?.options ?? [];

    expect(options.filter((option) => option.isCorrect)).toHaveLength(1);
    expect(options.find((option) => option.isCorrect)?.legacyId).toBe(2);
  });

  it("a relação pai-filho sobrevive", () => {
    const nodes = roundTrip(runtime()).publications[0]?.nodes ?? [];

    expect(nodes[0]?.parentId).toBeNull();
    expect(nodes[1]?.parentId).toBe(nodes[0]?.id);
  });

  it("acento, `\\` e chave atravessam intactos", () => {
    const question = roundTrip(runtime()).publications[0]?.nodes[1]?.question;

    expect(question?.statementLatex).toBe("Um capital de \\SI{1000}{\\real} à taxa de 2\\%");
    expect(question?.nickname).toBe("Montante à vista");
  });

  it("`null` continua `null`, e não vira string vazia", () => {
    // `""` e "sem valor" são coisas diferentes: um complemento vazio é um campo preenchido com
    // nada; um `originalLatex` nulo é uma questão que nunca teve origem registrada.
    const question = roundTrip(runtime()).publications[0]?.nodes[1]?.question;

    expect(question?.originalLatex).toBeNull();
    expect(question?.complementLatex).toBe("");
  });
});

describe("round-trip pelo arquivo inteiro", () => {
  it("exportar, escrever o zip, ler e importar dá o mesmo conteúdo", async () => {
    const source = runtime();
    const portable = toPortable(source);

    const archive = await writeArchive({
      workspace: portable,
      assets: [],
      appVersion: "0.0.0-test",
      exportedAt: "2026-08-10T00:00:00.000Z",
    });

    const { workspace: readBack } = await readArchive(archive);
    expect(readBack).toEqual(portable);

    const imported = toRuntime(readBack).workspace;
    expect(imported.publications[0]?.title).toBe("Juros e Descontos");
    expect(imported.publications[0]?.nodes[1]?.question?.options).toHaveLength(2);
  });
});

/** Um índice do destino vazio, com só o que o teste preenche. */
const index = (over: Partial<ExistingIndex> = {}): ExistingIndex => ({ ...EMPTY_INDEX, ...over });

/** A biblioteca 42 do legado — a origem que dá escopo ao `legacyId` do livro (ACV-11). */
const fromLibrary42 = () => toPortable({ ...runtime(), legacyId: 42 });

describe("colisões — nada é sobrescrito em silêncio", () => {
  it("a biblioteca de mesma origem (`legacyId`) vira colisão relatada", () => {
    const plan = toRuntime(fromLibrary42(), index({ workspacesByLegacyId: new Map([[42, "ws-42"]]) }));

    expect(plan.collisions).toContainEqual({ kind: "workspace", by: "legacyId", value: 42, existingId: "ws-42" });
  });

  it("publicação com o mesmo `legacyId` **na biblioteca de mesma origem** vira colisão relatada", () => {
    // Um import que atualizasse por conta própria transformaria "trazer um acervo" em
    // "sobrescrever o meu", e a diferença só apareceria depois de o trabalho de alguém sumir.
    const plan = toRuntime(
      fromLibrary42(),
      index({
        workspacesByLegacyId: new Map([[42, "ws-42"]]),
        publicationsByLegacyId: new Map([["ws-42", new Map([[7, "id-existente"]])]]),
      }),
    );

    expect(plan.collisions).toContainEqual({
      kind: "publication",
      by: "legacyId",
      value: 7,
      existingId: "id-existente",
    });
  });

  it("o mesmo `legacyId` de livro em **outra** biblioteca não é o mesmo livro (ACV-11)", () => {
    // A numeração do legado recomeça em cada biblioteca: o livro 7 da biblioteca 1 não tem nada a
    // ver com o livro 7 da 42, e acusar conflito ensinava a pessoa a ignorar o relatório.
    const plan = toRuntime(
      fromLibrary42(),
      index({
        workspacesByLegacyId: new Map([[1, "ws-1"]]),
        publicationsByLegacyId: new Map([["ws-1", new Map([[7, "livro-de-outra"]])]]),
        questionsByLegacyId: new Map([["livro-de-outra", new Map([[101, "questao-de-outra"]])]]),
      }),
    );

    expect(plan.collisions).toEqual([]);
  });

  it("arquivo sem origem legada não colide livro por `legacyId` — não há escopo que lhe dê sentido", () => {
    const plan = toRuntime(
      toPortable(runtime()),
      index({ publicationsByLegacyId: new Map([["ws-1", new Map([[7, "livro-de-outra"]])]]) }),
    );

    expect(plan.collisions).toEqual([]);
  });

  it("**ISBN** também colide — a chave que funciona para livro nascido no app", () => {
    /*
     * `legacyId` e `legacyUuid` são identidade de **origem**: só existem em quem veio do sistema
     * legado. Um livro cadastrado no app hoje, exportado e reimportado, não colidia por chave
     * nenhuma — duplicava em silêncio, e a simulação dizia "0 conflitos" com toda a razão e
     * nenhuma utilidade.
     *
     * O ISBN é o identificador que a pessoa digitou, e significa "é este livro" fora deste banco.
     */
    const plan = toRuntime(
      toPortable(runtime()),
      // Sem hífen no índice, com hífen no arquivo: é assim que a ficha catalográfica escreve, e
      // comparar sem normalizar deixaria passar a duplicata mais óbvia que existe.
      index({ publicationsByIsbn: new Map([["9788535700114", "id-mesmo-livro"]]) }),
    );

    expect(plan.collisions).toContainEqual({
      kind: "publication",
      by: "isbn",
      value: "9788535700114",
      existingId: "id-mesmo-livro",
    });
  });

  it("livro sem ISBN e sem chave legada não colide — e está certo", () => {
    // Não há nada que diga que é o mesmo livro. Inventar uma colisão a partir do título faria o
    // painel acusar conflito entre dois volumes diferentes da mesma coleção.
    const semChaves = runtime();
    const publicacao = semChaves.publications[0];
    const plan = toRuntime(
      toPortable({
        ...semChaves,
        publications: [{ ...publicacao!, legacyId: null, legacyUuid: null, isbn: null }],
      }),
      index({ publicationsByIsbn: new Map([["9788535700114", "outro"]]) }),
    );

    expect(plan.collisions).toEqual([]);
  });

  it("questão com o mesmo `legacyId` é relatada **dentro do livro que colidiu**, e só ali", () => {
    const plan = toRuntime(
      toPortable(runtime()),
      index({
        publicationsByLegacyUuid: new Map([["legacy-uuid-1", "mesmo-livro"]]),
        questionsByLegacyId: new Map([
          ["mesmo-livro", new Map([[101, "q-existente"]])],
          ["outro-livro", new Map([[101, "q-de-outro-livro"]])],
        ]),
      }),
    );

    expect(plan.collisions.filter((entry) => entry.kind === "question")).toEqual([
      { kind: "question", by: "legacyId", value: 101, existingId: "q-existente" },
    ]);
  });

  it("questão de livro que não colidiu não é relatada, mesmo com o `legacyId` igual", () => {
    const plan = toRuntime(
      toPortable(runtime()),
      index({ questionsByLegacyId: new Map([["outro-livro", new Map([[101, "q-de-outro-livro"]])]]) }),
    );

    expect(plan.collisions).toEqual([]);
  });

  it("destino vazio não gera colisão nenhuma", () => {
    expect(toRuntime(toPortable(runtime())).collisions).toEqual([]);
  });

  it("o plano existe mesmo com colisão — quem decide é quem chamou", () => {
    const plan = toRuntime(toPortable(runtime()), index({ publicationsByIsbn: new Map([["9788535700114", "x"]]) }));

    expect(plan.workspace.publications).toHaveLength(1);
  });
});
