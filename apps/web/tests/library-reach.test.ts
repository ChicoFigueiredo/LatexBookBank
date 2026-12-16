import { describe, expect, it } from "vitest";

import {
  entryPointsOf,
  reachOf,
  wouldCloseLoop,
  type InclusionEdge,
} from "@modules/workspaces/domain/library-reach";

/**
 * O alcance de uma biblioteca (ADR 0024): a inclusão passa adiante e não admite laço.
 *
 * Matemática Superior inclui Cálculo e EDO; EDO inclui Física-Matemática. Física-Matemática é
 * incluída também por Física — uma biblioteca pode ter vários pais.
 */
const edges: InclusionEdge[] = [
  { parentId: "mat", childId: "calc" },
  { parentId: "mat", childId: "edo" },
  { parentId: "edo", childId: "fismat" },
  { parentId: "fis", childId: "fismat" },
];

describe("o alcance", () => {
  it("é a própria biblioteca quando ela não inclui nenhuma", () => {
    expect(reachOf("calc", edges)).toEqual(["calc"]);
  });

  it("**passa adiante**: quem inclui EDO alcança o que EDO inclui", () => {
    expect(reachOf("mat", edges)).toEqual(["mat", "calc", "edo", "fismat"]);
  });

  it("não sobe: incluída não alcança quem a inclui", () => {
    expect(reachOf("edo", edges)).toEqual(["edo", "fismat"]);
  });

  it("não repete quem se alcança por dois caminhos", () => {
    const losango: InclusionEdge[] = [
      { parentId: "a", childId: "b" },
      { parentId: "a", childId: "c" },
      { parentId: "b", childId: "d" },
      { parentId: "c", childId: "d" },
    ];
    expect(reachOf("a", losango)).toEqual(["a", "b", "c", "d"]);
  });

  it("termina mesmo se um laço tiver escapado para o banco", () => {
    const laco: InclusionEdge[] = [
      { parentId: "a", childId: "b" },
      { parentId: "b", childId: "a" },
    ];
    expect(reachOf("a", laco)).toEqual(["a", "b"]);
  });
});

describe("a porta de entrada, que o selo da estante mostra", () => {
  it("é a incluída direta, mesmo para o que vem de mais fundo", () => {
    const entrada = entryPointsOf("mat", edges);
    expect(entrada.get("calc")).toBe("calc");
    expect(entrada.get("edo")).toBe("edo");
    expect(entrada.get("fismat")).toBe("edo");
    expect(entrada.has("mat")).toBe(false);
  });
});

describe("o laço é recusado", () => {
  it("incluir a si mesma", () => {
    expect(wouldCloseLoop("mat", "mat", edges)).toBe(true);
  });

  it("incluir quem já a alcança", () => {
    expect(wouldCloseLoop("fismat", "mat", edges)).toBe(true);
  });

  it("incluir a mesma biblioteca por um segundo pai não é laço", () => {
    expect(wouldCloseLoop("calc", "fismat", edges)).toBe(false);
  });
});
