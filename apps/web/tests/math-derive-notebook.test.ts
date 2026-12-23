import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { generateChapterNotebooks, type NotebookEngine } from "@modules/math-derive/application/generate-chapter-notebook";
import type { MathCell } from "@modules/math-derive/domain/cell";
import { parseCellSources } from "@modules/math-derive/domain/cell-files";
import { planNotebook, type ItemSource, type SourceCell } from "@modules/math-derive/domain/chapter-notebook";
import { buildItems, type TreeRow } from "@modules/math-derive/domain/item";
import { serializeNotebook, skeletonNotebook, sourceHash, type Ipynb } from "@modules/math-derive/domain/notebook-file";
import { conventionOf } from "@modules/math-derive/domain/numeric-convention";
import { addPublication, publicationEntry } from "@modules/math-derive/domain/publications-file";

const FME = readFileSync(new URL("./fixtures/math-derive/fme-v01-cap01-amostra.ipynb", import.meta.url), "utf8");

const row = (id: string, parentId: string | null, kind: string, extra: Partial<TreeRow> = {}): TreeRow => ({
  id,
  parentId,
  kind,
  title: null,
  originalLabel: null,
  bodyLatex: "",
  sortKey: id,
  question: null,
  ...extra,
});

const question = (statementLatex: string, answerLatex = "") => ({
  statementLatex,
  answerLatex,
  solutionLatex: "",
  correctOptions: [],
});

const ROWS: TreeRow[] = [
  row("c", null, "CHAPTER", { originalLabel: "I", title: "Noções" }),
  row("s", "c", "SECTION", { originalLabel: "I", title: "Proposição" }),
  row("t", "s", "SUBSECTION", { originalLabel: "1", bodyLatex: "Uma \\textbf{proposição}: $9 \\neq 5$." }),
  row("u1", "s", "QUESTION", { originalLabel: "1", question: question("$9 \\neq 5$", "V") }),
  row("u2", "s", "QUESTION", { originalLabel: "2", question: question("Explique o que é um axioma.") }),
];

const calc = (unicode: string, valor: "V" | "F" = "V"): MathCell => ({
  papel: "calculo",
  unicode,
  latex: unicode,
  esperado: { tipo: "verdade", valor },
  origem: "",
});

const source = (cells: SourceCell[]): ItemSource => ({ itemHash: null, cells });
const SOURCES = new Map<string, ItemSource>([
  ["u1", source([{ chave: "cap01-s01.e1#1", cell: calc("9 ≠ 5") }])],
  ["u2", source([{ chave: "cap01-s01.e2#t0", cell: { papel: "texto", markdown: "**Exercício 2**" } }])],
]);

const items = buildItems(ROWS);
const plan = planNotebook({ title: "Livro — Capítulo I", items, sources: SOURCES, convention: conventionOf(",", ".") });

const shape = (notebook: Ipynb) => ({
  top: Object.keys(notebook).sort(),
  metadata: Object.keys(notebook.metadata).sort(),
  kernel: notebook.metadata["kernelspec"],
  language: notebook.metadata["language_info"],
});

describe("Notebook de Capítulo", () => {
  it("monta teoria como texto, a conta como célula e marca a questão sem fórmula", () => {
    expect(plan.entries.map((e) => [e.tipo, e.chave])).toEqual([
      ["texto", "titulo"],
      ["texto", "cap01-s01.t1#teoria"],
      ["texto", "cap01-s01.e1#enunciado"],
      ["calculo", "cap01-s01.e1#1"],
    ]);
    expect(plan.entries[1]?.fonte).toBe("Uma **proposição**: $9 \\neq 5$.");
    expect(plan.entries[2]?.fonte).toBe("**Exercício 1** — $9 \\neq 5$ — gabarito: **V**");
    expect(plan.withoutFormula).toEqual(["cap01-s01.e2"]);
    expect(plan.pending).toEqual([]);
    expect(plan.hasFormulas).toBe(true);
  });

  it("questão sem transcrição ou com o texto mudado fica pendente, não sem fórmula", () => {
    const stale = new Map([["u1", { itemHash: "velho", cells: SOURCES.get("u1")!.cells }]]);
    const other = planNotebook({ title: "x", items, sources: stale, convention: conventionOf(",", ".") });
    expect(other.pending).toEqual(["cap01-s01.e1", "cap01-s01.e2"]);
    expect(other.hasFormulas).toBe(false);
  });

  it("tem a forma do cap01.ipynb do FME: chaves, metadados e tipos de célula", () => {
    const fme = JSON.parse(FME) as Ipynb;
    const made = skeletonNotebook(plan.entries, "pt-BR-escolar");
    const { acervo_id: _acervo, ...fmeMath } = fme.metadata.math_derive;
    expect(shape(made)).toEqual(shape(fme));
    expect(Object.keys(made.metadata.math_derive).sort()).toEqual(Object.keys(fmeMath).sort());

    for (const type of ["markdown", "code"] as const) {
      const ours = made.cells.find((c) => c.cell_type === type)!;
      const theirs = fme.cells.find((c) => c.cell_type === type)!;
      expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
      expect(ours.id).toMatch(/^[0-9a-f]{12}$/);
    }
    const ours = made.cells.find((c) => c.cell_type === "code")!.metadata["math_derive"] as Record<string, unknown>;
    const theirs = fme.cells.find((c) => c.cell_type === "code")!.metadata["math_derive"] as Record<string, unknown>;
    // `steps` só o motor escreve.
    expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).filter((k) => k !== "steps").sort());
    expect(ours["context"]).toEqual(theirs["context"]);
    expect(ours["source_hash"]).toBe(theirs["source_hash"]);
    expect(sourceHash("pt-BR-escolar", "9 ≠ 5")).toBe("948d6619f692b57d");
  });

  it("serializa como o Math Derive: o arquivo do FME faz ida e volta", () => {
    expect(serializeNotebook(JSON.parse(FME) as Ipynb)).toBe(FME);
  });

  it("gera os arquivos do PR com o retrato, a causa e a confirmação", async () => {
    const reviewed = new Map(SOURCES);
    reviewed.set(
      "u1",
      source([
        {
          chave: "cap01-s01.e1#1",
          cell: calc("9 ≠ 5"),
          review: { confirmedBy: null, confirmedAt: null, cause: "MOTOR", causeNote: "nota" },
        },
      ]),
    );
    const engine: NotebookEngine = {
      version: async () => "falso",
      run: async (input) => ({
        results: input.celulas
          .filter((c) => c.tipo === "calculo")
          .map((c) => ({ chave: c.chave, item: c.item!, veredito: "falhou" as const, paridade: true }) as never),
        ipynb: serializeNotebook(skeletonNotebook(input.celulas, input.perfil)),
      }),
    };
    const [chapter] = await generateChapterNotebooks(
      {
        store: {
          loadPublication: async () => ({ id: "p", title: "Livro", convention: conventionOf(",", "."), rows: ROWS }),
          loadSources: async () => reviewed,
        },
        engine,
        now: () => new Date("2026-12-23T12:00:00Z"),
      },
      { publicationId: "p", entry: { pasta: "fme/v01" } },
    );
    expect([...chapter!.files.keys()].sort()).toEqual([
      "livros/fme/v01/cap01.ipynb",
      "livros/fme/v01/fonte/secoes/cap01-s01.json",
      "livros/fme/v01/fonte/secoes/indice.json",
      "livros/fme/v01/rodadas/lbb-20261223-cap01/envio.json",
      "livros/fme/v01/rodadas/lbb-20261223-cap01/falhas.json",
      "livros/fme/v01/rodadas/lbb-20261223-cap01/resultados.json",
      "livros/fme/v01/rodadas/lbb-20261223-cap01/transcricao.json",
    ]);
    expect(chapter!.summary.uncaused).toEqual([]);
    expect(chapter!.summary.motorCauses.map((r) => [r.causa, r.nota_editor])).toEqual([["motor", "nota"]]);
    expect(chapter!.summary.branch).toBe("lbb/fme/v01/cap01-20261223");
  });

  it("capítulo só com questões sem fórmula não gera notebook", async () => {
    const rows = ROWS.filter((r) => r.id !== "u1");
    const [chapter] = await generateChapterNotebooks(
      {
        store: {
          loadPublication: async () => ({ id: "p", title: "Livro", convention: conventionOf(",", "."), rows }),
          loadSources: async () => SOURCES,
        },
        engine: null,
      },
      { publicationId: "p", entry: { pasta: "fme/v01" } },
    );
    expect(chapter!.summary.generated).toBe(false);
    expect(chapter!.files.size).toBe(0);
  });

  it("lê células de transcrição e de resultados", () => {
    const transcript = JSON.stringify([{ id: "cap01-s01.e1", celulas: [{ papel: "texto", markdown: "m" }, calc("1 = 1")] }]);
    const results = JSON.stringify([{ chave: "cap01-s01.e1#1", item: "cap01-s01.e1", unicode: "1 = 1", esperado: null, suspeita: "errata" }]);
    expect(parseCellSources([transcript]).get("cap01-s01.e1")!.cells.map((c) => c.chave)).toEqual([
      "cap01-s01.e1#t0",
      "cap01-s01.e1#1",
    ]);
    expect(parseCellSources([results]).get("cap01-s01.e1")!.cells[0]).toMatchObject({ chave: "cap01-s01.e1#1", cell: { suspeita: "errata" } });
  });

  it("inclui o livro no publicacoes.json sem reformatar os outros", () => {
    const text = '{\n  "formato": 1,\n  "publicacoes": {\n    "a": "fme/v01"\n  }\n}\n';
    const out = addPublication(text, "b", { pasta: "x/v01", perfil: "pt-BR-escolar" });
    expect(out).toContain('"a": "fme/v01",\n    "b": {"pasta": "x/v01", "perfil": "pt-BR-escolar"}\n  }');
    expect(publicationEntry(out, "b")?.pasta).toBe("x/v01");
    expect(addPublication(out, "b", { pasta: "outra/v01" })).toBe(out);
  });
});
