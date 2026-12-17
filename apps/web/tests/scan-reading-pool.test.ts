import { describe, expect, it } from "vitest";

import { printedDashLead, printedLead, stripUnreadNumber } from "@modules/scan/domain/reading-pool";

describe("reserva de leituras por número impresso", () => {
  it("lê o número impresso na primeira linha da leitura, com o asterisco, ou o ? de ilegível", () => {
    expect(printedLead("5.8\nThe data file br.dat")).toEqual({ number: "5.8", star: false, body: "The data file br.dat" });
    expect(printedLead("12.3* The data file oil.dat contains")).toEqual({ number: "12.3", star: true, body: "The data file oil.dat contains" });
    expect(printedLead("$C.4$ Suppose that")).toEqual({ number: "C.4", star: false, body: "Suppose that" });
    expect(printedLead("?\n(c) Are the signs")).toEqual({ number: "?", star: false, body: "(c) Are the signs" });
    expect(printedLead("(a) Estimate the model")).toBeNull();
    // O losango dos exercícios com dados ("9.11 ◆") vem depois do número, e não é parte do enunciado.
    expect(printedLead("9.11$\\blacklozenge$\nData for a monopolist's total revenue")).toEqual({ number: "9.11", star: false, body: "Data for a monopolist's total revenue" });
    expect(printedLead("7.14$\\blacklozenge$ (large data set) Use the data file cps.dat")).toEqual({ number: "7.14", star: false, body: "(large data set) Use the data file cps.dat" });
    // Maddala: o número do exercício é simples ("5.") e recomeça a cada capítulo.
    expect(printedLead("5. The phrase \"since the model\"")).toEqual({ number: "5", star: false, body: 'The phrase "since the model"' });
    expect(printedLead("17.* In the model")).toEqual({ number: "17", star: true, body: "In the model" });
    expect(printedLead("*15. Explain how you will estimate")).toEqual({ number: "15", star: true, body: "Explain how you will estimate" });
  });

  it("o recorte de continuação perde o ? da primeira linha antes de entrar no enunciado", () => {
    expect(stripUnreadNumber("? Compute the following probabilities:\n(a) $P(A)$")).toBe("Compute the following probabilities:\n(a) $P(A)$");
    expect(stripUnreadNumber("?\n(c) Are the signs")).toBe("(c) Are the signs");
    expect(stripUnreadNumber("(d) Plot the data")).toBe("(d) Plot the data");
    expect(stripUnreadNumber("\\fbox{?}")).toBe("\\fbox{?}");
  });
});

describe("o número capítulo-problema do Hadley", () => {
  it("lê o número com hífen, til ou travessão e tira o asterisco", () => {
    expect(printedDashLead("7-55. Find the matrix $A$.")).toEqual({ number: "7-55", star: false, body: "Find the matrix $A$." });
    expect(printedDashLead("*5-10. Prove that")).toEqual({ number: "5-10", star: true, body: "Prove that" });
    expect(printedDashLead("3~33. If two")).toEqual({ number: "3-33", star: false, body: "If two" });
    expect(printedDashLead("2 — 43. Two vectors")).toEqual({ number: "2-43", star: false, body: "Two vectors" });
  });

  it("o recorte de continuação vem com ? e o sem número não é lido", () => {
    expect(printedDashLead("?\n$x = 1$")).toEqual({ number: "?", star: false, body: "$x = 1$" });
    expect(printedDashLead("Find the matrix")).toBeNull();
  });
});
