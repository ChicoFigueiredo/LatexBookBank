import { describe, expect, it } from "vitest";

import { areaOf, areaOfBook, bookName, collectionName, notebookOf, parsePublicationMap } from "@modules/math-derive/domain/acervo";

describe("os nomes do acervo (os mesmos do migrar.py do Math Derive)", () => {
  const map = parsePublicationMap(
    JSON.stringify({
      publicacoes: {
        a: { pasta: "stewart/v02", perfil: "pt-BR-escolar" },
        b: { pasta: "larson/v01" },
        c: { pasta: "guidorizzi/v04" },
        d: { pasta: "larson-farber/v01" },
        e: { pasta: "schaum-probabilidade/v01" },
        f: { pasta: "elon-analise-real/v01" },
        g: "baldor/aritmetica",
        h: "livro-novo/v03",
      },
    }),
  );
  const name = (id: string): string => bookName(map.get(id) as never);

  it("livro numerado leva o nome da coleção; livro único de estatística leva o nome curto", () => {
    expect(["a", "b", "c", "d", "e", "f"].map(name)).toEqual([
      "Stewart vol. 2",
      "Larson tomo 1",
      "Guidorizzi vol. 4",
      "Larson e Farber",
      "Schaum Lipschutz",
      "Análise Real vol. 1",
    ]);
    expect(name("g")).toBe("Aritmética");
    // Coleção que o mapa não conhece segue pelo slug, sem inventar nome.
    expect(name("h")).toBe("v03");
  });

  it("o notebook leva coleção, livro e a área sugerida (só das coleções conhecidas)", () => {
    expect(notebookOf(map.get("a") as never, 3, "Limites")).toMatchObject({
      colecao: "stewart",
      colecao_nome: "Cálculo — James Stewart (7ª ed.)",
      grupo: "v02",
      grupo_nome: "Stewart vol. 2",
      slug: "cap03",
      titulo: "Stewart vol. 2 — Limites",
      area: "calculo",
      area_nome: "Cálculo",
    });
    expect(notebookOf(map.get("d") as never, 1, null)).toMatchObject({ area: "estatistica", grupo_nome: "Larson e Farber", titulo: "Larson e Farber — Cap. 1" });
    expect(notebookOf(map.get("h") as never, 1, null)).not.toHaveProperty("area");
  });

  it("álgebra linear: coleção de um livro só, com a área nova (os nomes do migrar.py)", () => {
    expect(notebookOf({ colecao: "boldrini", grupo: "v01" } as never, 2, "Matrizes")).toMatchObject({
      colecao: "boldrini",
      colecao_nome: "Álgebra Linear — Boldrini",
      grupo_nome: "Boldrini",
      titulo: "Boldrini — Matrizes",
      area: "algebra-linear",
      area_nome: "Álgebra Linear",
    });
    expect(notebookOf({ colecao: "friedberg-insel-spence", grupo: "v01" } as never, 1, null)).toMatchObject({
      grupo_nome: "Friedberg, Insel e Spence",
      area: "algebra-linear",
    });
  });
});

describe("a área de uma coleção (a mesma do acervo e da Conferência)", () => {
  it("dá a área de cada família de coleção", () => {
    expect(["stewart", "larson", "guidorizzi"].map(areaOf)).toEqual(["calculo", "calculo", "calculo"]);
    expect(["elon-analise-real", "elon-curso-analise"].map(areaOf)).toEqual(["analise", "analise"]);
    expect(["ross", "devore", "larson-farber"].map(areaOf)).toEqual(["estatistica", "estatistica", "estatistica"]);
    expect(["strang", "lay", "elon-algebra-linear"].map(areaOf)).toEqual(["algebra-linear", "algebra-linear", "algebra-linear"]);
    expect(areaOf("fme")).toBe("ensino-medio");
    expect(areaOf("baldor")).toBe("ensino-basico");
    // Equações Diferenciais: `calculo` até a área própria (#208), com os nomes do `migrar.py`.
    expect(["boyce-diprima", "schaum-equacoes-diferenciais", "apostila-kroton-cdi"].map((c) => areaOf(c))).toEqual(["calculo", "calculo", "calculo"]);
    expect(bookName({ colecao: "boyce-diprima", grupo: "v01" })).toBe("Boyce e DiPrima");
    expect(bookName({ colecao: "apostila-kroton-cdi", grupo: "v03" })).toBe("Kroton CDI vol. 3");
    expect(collectionName("apostila-kroton-cdi")).toBe("Cálculo Diferencial e Integral — Kroton");
  });

  it("coleção sem área dá undefined", () => {
    expect(areaOf("livro-novo")).toBeUndefined();
    // Livro com área própria (só com o grupo): o FME v11 é de matemática financeira; os outros volumes seguem a coleção.
    expect(areaOfBook("fme", "v11")).toBe("financeira");
    expect(areaOfBook("fme", "v10")).toBe("ensino-medio");
    expect(areaOf("fme")).toBe("ensino-medio");
  });
});
