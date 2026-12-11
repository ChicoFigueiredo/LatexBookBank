import { describe, expect, it } from "vitest";

import { railHref, railModules } from "../app/rail";
import {
  byHumanReviewAge,
  describeHumanReviewWait,
  readyCountLabel,
} from "@modules/publications/domain/human-review";
import { EMPTY_RAIL_SUMMARY } from "@modules/workspaces/domain/rail-summary";

/**
 * A frase da espera é dita em quatro telas (estante, página do livro, fila, bibliotecas); se ela
 * mudar de forma aqui, muda nas quatro de uma vez. O que estes testes guardam são as bordas: o dia
 * que vira no fuso de Brasília, e o relógio adiantado.
 */

const AGORA = new Date("2026-12-11T15:00:00.000Z");

describe("describeHumanReviewWait", () => {
  it("diz a data e os dias na frase do chip", () => {
    const wait = describeHumanReviewWait(new Date("2026-12-08T12:00:00.000Z"), AGORA);

    expect(wait).toMatchObject({ date: "08/12/2026", days: 3, relative: "há 3 dias" });
    expect(wait.phrase).toBe("Pronto para o seu parecer desde 08/12/2026 (há 3 dias)");
    expect(wait.readyAt).toBe("2026-12-08T12:00:00.000Z");
  });

  it("chama de 'hoje' e de 'ontem', e não de 'há 0 dias' nem 'há 1 dia'", () => {
    expect(describeHumanReviewWait(new Date("2026-12-11T09:00:00.000Z"), AGORA).relative).toBe("hoje");
    expect(describeHumanReviewWait(new Date("2026-12-10T09:00:00.000Z"), AGORA).relative).toBe("ontem");
  });

  it("usa o dia de Brasília: 22h do dia 10 lá já é dia 11 em UTC, e continua dia 10", () => {
    const wait = describeHumanReviewWait(new Date("2026-12-11T01:30:00.000Z"), AGORA);

    expect(wait.date).toBe("10/12/2026");
  });

  it("relógio adiantado nunca vira dias negativos", () => {
    const wait = describeHumanReviewWait(new Date("2026-12-12T09:00:00.000Z"), AGORA);

    expect(wait.days).toBe(0);
    expect(wait.relative).toBe("hoje");
  });
});

describe("fila", () => {
  it("ordena do mais antigo ao mais novo", () => {
    const itens = [
      { readyAt: "2026-12-10T00:00:00.000Z" },
      { readyAt: "2026-12-01T00:00:00.000Z" },
      { readyAt: "2026-12-05T00:00:00.000Z" },
    ];

    expect([...itens].sort(byHumanReviewAge).map((i) => i.readyAt.slice(0, 10))).toEqual([
      "2026-12-01",
      "2026-12-05",
      "2026-12-10",
    ]);
  });

  it("conta no singular e no plural", () => {
    expect(readyCountLabel(1)).toBe("1 pronto");
    expect(readyCountLabel(4)).toBe("4 prontos");
  });
});

describe("rail", () => {
  it("'Revisão humana' fica em Produção, com a contagem rosa só quando há livro esperando", () => {
    const vazio = railModules(EMPTY_RAIL_SUMMARY).find((m) => m.id === "revisao-humana");
    expect(vazio).toMatchObject({ label: "Revisão humana", group: "Produção" });
    expect(vazio?.badge).toBeUndefined();

    const com = railModules({ ...EMPTY_RAIL_SUMMARY, humanReview: 3 }).find(
      (m) => m.id === "revisao-humana",
    );
    expect(com).toMatchObject({ badge: 3, badgeTone: "pink" });
  });

  it("leva à fila global", () => {
    expect(railHref("revisao-humana")).toBe("/revisao-humana");
  });
});
