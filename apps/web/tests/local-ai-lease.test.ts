import { describe, expect, it } from "vitest";

import { LocalAiLease, type CommandResult, type CommandRunner } from "@modules/local-ai/application/local-ai-lease";
import { DEFAULT_CONSUMERS, parseConsumers } from "@modules/local-ai/domain/consumers";

/** Um `dag` de mentira: guarda o estado da IA e responde aos comandos. */
function fakeDag(state: { ia: "rodando" | "pausada"; lockedFor?: number }): CommandRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async run(command): Promise<CommandResult> {
      const text = command.join(" ");
      calls.push(text);
      if (state.lockedFor && state.lockedFor > 0 && text !== "dag controle") {
        state.lockedFor -= 1;
        return { code: 1, output: "Error: database is locked" };
      }
      if (text === "dag controle") return { code: 0, output: `acervo rodando\nia ${state.ia}\n` };
      if (text === "dag controle ia pausar") state.ia = "pausada";
      if (text === "dag controle ia ligar") state.ia = "rodando";
      return { code: 0, output: "ok" };
    },
  };
}

const lease = (runner: CommandRunner) =>
  new LocalAiLease({ consumers: DEFAULT_CONSUMERS, runner, sleep: async () => undefined, retryMs: 0 });

describe("o aluguel da IA local", () => {
  it("pausa o dag que estava rodando, trabalha e devolve", async () => {
    const state = { ia: "rodando" as const };
    const dag = fakeDag(state as { ia: "rodando" | "pausada" });
    const seen: string[] = [];
    await lease(dag).run(async () => {
      seen.push((state as { ia: string }).ia);
    });
    expect(seen).toEqual(["pausada"]);
    expect((state as { ia: string }).ia).toBe("rodando");
  });

  it("não devolve o que já estava parado", async () => {
    const state: { ia: "rodando" | "pausada" } = { ia: "pausada" };
    const dag = fakeDag(state);
    await lease(dag).run(async () => undefined);
    expect(dag.calls).toEqual(["dag controle"]);
    expect(state.ia).toBe("pausada");
  });

  it("devolve mesmo quando o trabalho falha", async () => {
    const state: { ia: "rodando" | "pausada" } = { ia: "rodando" };
    await expect(
      lease(fakeDag(state)).run(async () => {
        throw new Error("a IA caiu");
      }),
    ).rejects.toThrow("a IA caiu");
    expect(state.ia).toBe("rodando");
  });

  it("tenta de novo quando o banco do dag está trancado", async () => {
    const state: { ia: "rodando" | "pausada"; lockedFor: number } = { ia: "rodando", lockedFor: 3 };
    await lease(fakeDag(state)).run(async () => undefined);
    expect(state.ia).toBe("rodando");
    expect(state.lockedFor).toBe(0);
  });

  it("o aluguel de dentro não pausa nem devolve: quem manda é o de fora", async () => {
    const state: { ia: "rodando" | "pausada" } = { ia: "rodando" };
    const dag = fakeDag(state);
    const outer = lease(dag);
    await outer.run(async () => {
      await outer.run(async () => undefined);
      expect(state.ia).toBe("pausada");
    });
    expect(dag.calls.filter((c) => c.endsWith("pausar"))).toHaveLength(1);
    expect(dag.calls.filter((c) => c.endsWith("ligar"))).toHaveLength(1);
  });

  it("recusa seguir quando não consegue pausar", async () => {
    const runner: CommandRunner = {
      async run(command) {
        return command.join(" ") === "dag controle" ? { code: 0, output: "ia rodando" } : { code: 2, output: "falhou" };
      },
    };
    let worked = false;
    await expect(
      lease(runner).run(async () => {
        worked = true;
      }),
    ).rejects.toThrow(/Não consegui pausar dag/);
    expect(worked).toBe(false);
  });
});

describe("a lista de consumidores", () => {
  it("o padrão é o dag; off e lista vazia desligam", () => {
    expect(parseConsumers(null).consumers).toEqual(DEFAULT_CONSUMERS);
    expect(DEFAULT_CONSUMERS[0]?.pause).toEqual(["dag", "controle", "ia", "pausar"]);
    expect(DEFAULT_CONSUMERS[0]?.resume).toEqual(["dag", "controle", "ia", "ligar"]);
    expect(parseConsumers("off").consumers).toEqual([]);
    expect(parseConsumers("[]").consumers).toEqual([]);
  });

  it("lê a lista do ambiente e ignora o consumidor mal descrito", () => {
    const parsed = parseConsumers(
      JSON.stringify([
        { name: "outro", status: ["o", "status"], pause: ["o", "p"], resume: ["o", "r"], runningPattern: "up" },
        { name: "ruim", status: "não é lista" },
      ]),
    );
    expect(parsed.consumers.map((c) => c.name)).toEqual(["outro"]);
    expect(parsed.problems).toHaveLength(1);
    expect(parseConsumers("{{").problems[0]).toMatch(/não é JSON/);
  });
});
