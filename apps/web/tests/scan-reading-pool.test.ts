import { describe, expect, it } from "vitest";

import { fitsText, printedLead, trimToOwn } from "@modules/scan/domain/reading-pool";

describe("reserva de leituras por número impresso", () => {
  it("lê o número impresso na primeira linha da leitura, com o asterisco, ou o ? de ilegível", () => {
    expect(printedLead("5.8\nThe data file br.dat")).toEqual({ number: "5.8", star: false, body: "The data file br.dat" });
    expect(printedLead("12.3* The data file oil.dat contains")).toEqual({ number: "12.3", star: true, body: "The data file oil.dat contains" });
    expect(printedLead("$C.4$ Suppose that")).toEqual({ number: "C.4", star: false, body: "Suppose that" });
    expect(printedLead("?\n(c) Are the signs")).toEqual({ number: "?", star: false, body: "(c) Are the signs" });
    expect(printedLead("(a) Estimate the model")).toBeNull();
    // Maddala: o número do exercício é simples ("5.") e recomeça a cada capítulo.
    expect(printedLead("5. The phrase \"since the model\"")).toEqual({ number: "5", star: false, body: 'The phrase "since the model"' });
    expect(printedLead("17.* In the model")).toEqual({ number: "17", star: true, body: "In the model" });
  });

  it("corta a leitura no número do exercício seguinte, que o recorte trouxe junto", () => {
    const body = "The file has 10 observations.\n(a) Estimate it.\n2.9 The next exercise starts here\n(a) Another";
    expect(trimToOwn(body, "2.8")).toBe("The file has 10 observations.\n(a) Estimate it.");
    expect(trimToOwn("(a) one\n(b) two", "2.8")).toBe("(a) one\n(b) two");
    expect(trimToOwn("In the model\n(a) Estimate it.\n6. Another exercise follows", "5")).toBe("In the model\n(a) Estimate it.");
    // Referência a seção ou equação no meio da frase não corta.
    expect(trimToOwn("Use the model in\n2.7 to answer", "2.8")).toBe("Use the model in\n2.7 to answer");
  });

  it("aceita a leitura quando as palavras do enunciado da camada estão nela, e recusa a de outro exercício", () => {
    const layer = "The data file oil.dat contains 88 annual observations on the price of oil. Estimate the regression";
    expect(fitsText("The data file $oil.dat$ contains 88 annual observations on the price of oil.\n(a) Estimate the regression $y$", layer)).toBe(true);
    expect(fitsText("Reconsider the presidential voting data (fair.dat) introduced in Exercise 2.14, estimate the model", layer)).toBe(false);
  });
});
