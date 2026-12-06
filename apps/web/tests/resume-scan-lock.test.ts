import { describe, expect, it } from "vitest";

import { ScanRunStateError, resumeScan } from "@modules/scan/application/control-scan";
import type { ScanRun, ScanRunner, ScanStore } from "@modules/scan/application/scan-store";
import type { ScanRunState } from "@modules/scan/domain/scan-run";

/**
 * Retomar com dois processos do app no mesmo banco (a release de produção e o dev server): quem
 * clica em "Retomar" não pode duplicar uma varredura que OUTRO processo está tocando. O que separa
 * os dois casos é o batimento (`heartbeatAt`), que o executor grava a cada passo.
 */

const AGORA = new Date("2026-12-05T12:00:00Z");
const INICIO_DESTE_PROCESSO = new Date("2026-12-05T10:00:00Z");
const segundosAtras = (s: number) => new Date(AGORA.getTime() - s * 1000);

function montar(run: Partial<ScanRun> & { state: ScanRunState }, runningHere = false) {
  const updates: Array<Record<string, unknown>> = [];
  const ensured: string[] = [];
  const completa = { id: "run-1", createdAt: segundosAtras(3600), heartbeatAt: null, ...run } as ScanRun;
  const store = {
    findRun: async (id: string) => (id === completa.id ? completa : null),
    updateRun: async (_id: string, patch: Record<string, unknown>) => {
      updates.push(patch);
    },
  } as unknown as ScanStore;
  const runner: ScanRunner = {
    ensure: (id) => void ensured.push(id),
    isRunning: () => runningHere,
  };
  return {
    updates,
    ensured,
    deps: { store, runner, now: () => AGORA, processStartedAt: INICIO_DESTE_PROCESSO },
  };
}

describe("retomar uma varredura (trava entre processos)", () => {
  it("recusa quando outro processo bate o coração há pouco, e diz há quantos segundos", async () => {
    const { deps, updates, ensured } = montar({ state: "EXTRACTING", heartbeatAt: segundosAtras(12) });

    const erro = await resumeScan(deps, "run-1").then(
      () => null,
      (e: unknown) => e,
    );

    expect(erro).toBeInstanceOf(ScanRunStateError);
    const mensagem = (erro as Error).message;
    expect(mensagem).toContain("outro processo");
    expect(mensagem).toContain("12 s");
    // Nada foi tocado: nem o banco, nem o executor deste processo.
    expect(updates).toEqual([]);
    expect(ensured).toEqual([]);
  });

  it("retoma quando o batimento venceu (90 s) — o outro processo morreu", async () => {
    const { deps, updates, ensured } = montar({ state: "EXTRACTING", heartbeatAt: segundosAtras(120) });

    await resumeScan(deps, "run-1");

    expect(updates).toHaveLength(1);
    expect(ensured).toEqual(["run-1"]);
  });

  it("retoma na hora quando o último batimento é anterior ao início deste processo (reinício)", async () => {
    // 5 s atrás seria "vivo" pelo prazo, mas este processo nasceu depois: quem batia era o antigo.
    const { deps, ensured } = montar({ state: "EXTRACTING", heartbeatAt: segundosAtras(5) });

    await resumeScan({ ...deps, processStartedAt: segundosAtras(2) }, "run-1");

    expect(ensured).toEqual(["run-1"]);
  });

  it("sem batimento nenhum, vale a criação da execução", async () => {
    const recente = montar({ state: "QUEUED", heartbeatAt: null, createdAt: segundosAtras(10) });
    await expect(resumeScan(recente.deps, "run-1")).rejects.toBeInstanceOf(ScanRunStateError);

    const antiga = montar({ state: "QUEUED", heartbeatAt: null, createdAt: segundosAtras(600) });
    await resumeScan(antiga.deps, "run-1");
    expect(antiga.ensured).toEqual(["run-1"]);
  });

  it.each(["FAILED", "CANCELLED"] as const)("%s continua retomável, mesmo com batimento recente", async (state) => {
    const { deps, updates, ensured } = montar({ state, heartbeatAt: segundosAtras(3) });

    await resumeScan(deps, "run-1");

    expect(updates[0]).toMatchObject({ state: "QUEUED", cancelRequested: false });
    expect(ensured).toEqual(["run-1"]);
  });

  it("se este processo já a executa, não faz nada e não reclama", async () => {
    const { deps, updates, ensured } = montar({ state: "EXTRACTING", heartbeatAt: segundosAtras(1) }, true);

    await resumeScan(deps, "run-1");

    expect(updates).toEqual([]);
    expect(ensured).toEqual([]);
  });

  it("execução que já terminou continua recusada", async () => {
    const { deps } = montar({ state: "READY_FOR_REVIEW" });
    await expect(resumeScan(deps, "run-1")).rejects.toBeInstanceOf(ScanRunStateError);
  });
});
