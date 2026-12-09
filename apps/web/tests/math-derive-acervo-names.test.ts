import { describe, expect, it } from "vitest";

import { bookName, notebookOf, parsePublicationMap } from "@modules/math-derive/domain/acervo";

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
});
