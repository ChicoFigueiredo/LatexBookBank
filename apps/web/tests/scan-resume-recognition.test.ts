import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

import { createMathPass } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import type { ScanRunner } from "@modules/scan/application/scan-store";
import { isUnreconciledBox } from "@modules/scan/domain/box-reading";
import { carryRecognition } from "@modules/scan/domain/carry-recognition";
import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import type { ScanItem } from "@modules/scan/domain/scan-item";

import { createTempDatabase } from "./support/temp-database";
import { seedBookWithSource } from "./support/scan-seed";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * Retomar uma varredura não joga fora o que a visão já leu (Geometría: 1.562 leituras, ~6 h de placa de vídeo;
 * o Solucionario perdeu ~1.190 assim).
 */

const profile = captureProfile("book-baldor-geometria-v1")!;
const fixture = (n: number): PageModel =>
  buildLines(JSON.parse(readFileSync(new URL(`./fixtures/scan/geometria/p${String(n).padStart(3, "0")}.json`, import.meta.url), "utf8")) as RawPage);

/** A proposta gravada: ids estáveis por posição, como depois de `replaceItems`. */
function stored(pages: PageModel[], prefix: string): ScanItem[] {
  return buildProposal(pages, profile).items.map((item, index) => ({
    ...item,
    id: `${prefix}${index}`,
    sortOrder: index,
    reviewedText: null,
    reviewedLatex: null,
    proposed: { kind: item.kind, parentKey: item.parentKey, title: item.title, originalLabel: item.originalLabel, number: item.number, regions: item.regions, text: item.text, latex: item.latex, confidence: item.confidence },
    origin: "SCAN" as const,
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
  }));
}

const reading = (latex: string) => ({ latex, confidence: 0.9, alternatives: [], providerId: "fake", model: "gemma3:12b", durationMs: 9000, recognizedAt: "2026-12-06T00:00:00.000Z" });

const apply = (items: readonly ScanItem[], changed: readonly ScanItem[]): ScanItem[] => items.map((item) => changed.find((one) => one.id === item.id) ?? item);

describe("carryRecognition: a leitura volta ao item novo onde chave, tipo, texto e recortes batem", () => {
  const before = stored([fixture(121), fixture(122)], "antes");
  const group = before.find((item) => item.kind === "EXERCISE_GROUP")!;
  const paragraph = before.find((item) => item.kind === "CONTENT");

  it("devolve a leitura, tira a marca de caixa repartida e volta a pedir revisão do que estava aceitável", () => {
    const read: ScanItem[] = before.map((item) =>
      item.id === group.id
        ? { ...item, mathResult: reading("1. Hallar $x$ R. $4$\n2. Hallar $y$ R. $5$"), metadata: { ...item.metadata, boxReconciled: 1, boxItems: 2, instruction: "Hallar:" } }
        : item,
    );
    const after = stored([fixture(121), fixture(122)], "depois");
    const result = carryRecognition(read, after);

    const carried = result.changed.find((item) => item.key === group.key)!;
    expect(carried.id).toBe(after.find((item) => item.key === group.key)!.id);
    expect(carried.mathResult?.latex).toBe("1. Hallar $x$ R. $4$\n2. Hallar $y$ R. $5$");
    // A repartição é refeita, sem a visão: a caixa com leitura e sem a marca é repartida de novo.
    expect(carried.metadata["boxReconciled"]).toBeUndefined();
    expect(isUnreconciledBox(carried)).toBe(true);
    expect(result).toMatchObject({ carried: 1, dropped: 0 });
  });

  it("o que mudou (texto ou recorte) volta para a visão, e a leitura antiga é contada como perdida", () => {
    const target = paragraph ?? before.find((item) => item.kind === "QUESTION")!;
    const read = before.map((item) => (item.id === target.id ? { ...item, mathResult: reading("lido") } : item));

    const otherText = stored([fixture(121), fixture(122)], "d").map((item) => (item.key === target.key ? { ...item, text: `${item.text} outra leitura do OCR` } : item));
    expect(carryRecognition(read, otherText)).toMatchObject({ changed: [], carried: 0, dropped: 1 });

    const otherBox = stored([fixture(121), fixture(122)], "d").map((item) =>
      item.key === target.key ? { ...item, regions: item.regions.map((region) => ({ ...region, box: { ...region.box, y: region.box.y + 0.01 } })) } : item,
    );
    expect(carryRecognition(read, otherBox)).toMatchObject({ changed: [], carried: 0, dropped: 1 });

    const gone = stored([fixture(121), fixture(122)], "d").filter((item) => item.key !== target.key);
    expect(carryRecognition(read, gone)).toMatchObject({ changed: [], carried: 0, dropped: 1 });
  });

  it("de outra varredura (`byRegions`): o recorte casa quando a chave deslizou e a camada de texto mudou só um pouco", () => {
    const target = paragraph ?? before.find((item) => item.kind === "QUESTION")!;
    const read = before.map((item) => (item.id === target.id ? { ...item, mathResult: reading("lido") } : item));

    // A camada mudou (hífen com espaço, marcador de ilegível) e a chave deslizou: nada casa pela chave.
    const shifted = stored([fixture(121), fixture(122)], "d").map((item) =>
      item.key === target.key ? { ...item, key: `${item.key}-deslocada`, text: `${item.text} ` } : item,
    );
    expect(carryRecognition(read, shifted)).toMatchObject({ changed: [], carried: 0, dropped: 1 });
    const byRegions = carryRecognition(read, shifted, { byRegions: true });
    expect(byRegions).toMatchObject({ carried: 1, dropped: 0, byRegion: 1 });
    expect(byRegions.changed[0]!.key).toBe(`${target.key}-deslocada`);
    expect(byRegions.changed[0]!.mathResult?.latex).toBe("lido");

    // Outro texto de verdade no mesmo recorte (não é a mesma coisa): a leitura não vai.
    const other = stored([fixture(121), fixture(122)], "d").map((item) => (item.key === target.key ? { ...item, key: "outra", text: "texto de outra coisa inteiramente" } : item));
    expect(carryRecognition(read, other, { byRegions: true })).toMatchObject({ changed: [], carried: 0, dropped: 1 });

    // Outro recorte: a leitura não vai.
    const moved = stored([fixture(121), fixture(122)], "d").map((item) =>
      item.key === target.key ? { ...item, key: "outra", regions: item.regions.map((region) => ({ ...region, box: { ...region.box, y: region.box.y + 0.01 } })) } : item,
    );
    expect(carryRecognition(read, moved, { byRegions: true })).toMatchObject({ changed: [], carried: 0, dropped: 1 });
  });

  it("a questão repartida da caixa não atravessa (a repartição a refaz), e o veredito da estrutura atravessa", () => {
    const question = before.find((item) => item.kind === "QUESTION")!;
    const read = before.map((item) =>
      item.id === question.id
        ? { ...item, mathResult: reading("fatia"), metadata: { ...item.metadata, boxRead: 1, structureHash: "abc", structureNature: "sub", structureOutcome: "resolved" } }
        : item,
    );
    const result = carryRecognition(read, stored([fixture(121), fixture(122)], "d"));
    expect(result.carried).toBe(0);
    expect(result.changed).toEqual([]);

    const verdict = before.map((item) => (item.id === question.id ? { ...item, metadata: { ...item.metadata, structureHash: "abc", structureNature: "sub", structureOutcome: "resolved" } } : item));
    const carriedVerdict = carryRecognition(verdict, stored([fixture(121), fixture(122)], "d")).changed[0]!;
    expect(carriedVerdict.key).toBe(question.key);
    expect(carriedVerdict.metadata["structureHash"]).toBe("abc");
    expect(carriedVerdict.mathResult).toBeNull();
  });

  it("na retomada, o reconhecedor não é chamado para quem já tinha leitura, e a caixa é repartida sem a visão", async () => {
    const read = before.map((item) => (item.id === group.id ? { ...item, mathResult: reading("1. Hallar $x$ R. $4$\n2. Hallar $y$ R. $5$\n3. Calcular $z$ R. $6$") } : item));
    // A retomada: itens novos (sem leitura), a leitura antiga devolvida.
    const fresh = stored([fixture(121), fixture(122)], "n");
    const carried = apply(fresh, carryRecognition(read, fresh).changed);

    let calls = 0;
    const recognizer: MathRecognitionProvider = {
      id: "falso",
      recognize: async () => {
        calls++;
        throw new MathRecognitionError("não devia ser chamado", "falso");
      },
    };
    const saved = new Map<string, ScanItem>();
    const pass = createMathPass(recognizer, "m");
    const outcome = await pass.run({
      run: {} as never,
      items: carried,
      pdf: {} as OpenedPdf,
      policy: "auto",
      save: async ({ upserts }) => {
        for (const item of upserts) saved.set(item.id, item);
      },
      cancelled: async () => false,
    });

    // A caixa tinha leitura: nenhuma chamada para ela; o que a visão ainda teria de ler (itens sem leitura) é outra conta.
    const groupCalls = outcome.warnings.filter((warning) => warning.includes("EXERCISE_GROUP"));
    expect(groupCalls).toEqual([]);
    const afterGroup = saved.get(carried.find((item) => item.key === group.key)!.id)!;
    expect(afterGroup.metadata["boxReconciled"]).toBe(1);
    expect(afterGroup.mathResult?.latex).toContain("3. Calcular $z$");
    // As questões saíram da leitura da caixa (as do OCR recebem a fatia; as que o OCR não segmentou são criadas).
    expect([...saved.values()].filter((item) => item.kind === "QUESTION" && item.mathResult !== null).length).toBeGreaterThanOrEqual(3);
    // Nenhuma chamada foi feita para a caixa (só os itens que não tinham leitura podem ter ido, e eles não existem neste recorte).
    expect(calls).toBe(outcome.calls);
  });
});

/** Um executor que não roda nada sozinho: o teste decide quando o laço anda. */
class ManualRunner implements ScanRunner {
  ensure() {}
  isRunning() {
    return false;
  }
}

const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

describe("retomar uma varredura de verdade (SQLite, pdf.js)", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  it("a leitura da visão sobrevive à retomada: o reconhecedor não é chamado de novo para os itens que já tinham leitura", async () => {
    const { startScan } = await import("@modules/scan/application/start-scan");
    const { runScan } = await import("@modules/scan/application/run-scan");
    const { PrismaScanStore, PrismaScanSources, storageKeyOfAsset } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PdfjsDocumentReader } = await import("@modules/scan/infrastructure/pdfjs-document-reader");
    const seeded = await seedBookWithSource("formulas.pdf", "retomar-com-leitura");
    const store = new PrismaScanStore();
    const runDeps = { store, storage: seeded.storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset };

    const { run } = await startScan(
      { store, runner: new ManualRunner(), sources: new PrismaScanSources(), sha256 },
      { publicationId: seeded.publication.id, profileId: "book-v1", useAi: false, recognizeMath: "auto" },
    );

    let first = 0;
    const firstReader: MathRecognitionProvider = {
      id: "falso",
      recognize: async () => {
        first++;
        return { latex: "\\det A = -2", confidence: 0.9, alternatives: [], providerId: "falso", model: "m", durationMs: 1 };
      },
    };
    await runScan({ ...runDeps, math: createMathPass(firstReader, "m") }, run.id);
    expect((await store.findRun(run.id))?.state).toBe("READY_FOR_REVIEW");
    expect(first).toBeGreaterThan(0);
    const read = (await store.listItems(run.id)).filter((item) => item.mathResult !== null);
    expect(read.length).toBeGreaterThan(0);

    // A varredura cai depois da visão (como a da Geometría, na repartição) e é retomada.
    await store.updateRun(run.id, { state: "FAILED", error: "caiu depois da visão", finishedAt: new Date() });
    let second = 0;
    const secondReader: MathRecognitionProvider = {
      id: "falso",
      recognize: async () => {
        second++;
        throw new MathRecognitionError("não devia ser chamado", "falso");
      },
    };
    await runScan({ ...runDeps, math: createMathPass(secondReader, "m") }, run.id);

    expect(second).toBe(0);
    const done = await store.findRun(run.id);
    expect(done?.state).toBe("READY_FOR_REVIEW");
    expect(done?.warnings.join(" ")).toMatch(/Retomada: \d+ leituras da visão foram reaproveitadas/);
    const after = await store.listItems(run.id);
    for (const item of read) {
      const again = after.find((one) => one.key === item.key)!;
      expect(again.id).not.toBe(item.id);
      expect(again.mathResult).toEqual(item.mathResult);
      expect(again.reviewState).toBe(item.reviewState);
      expect(again.diagnostic).toEqual(item.diagnostic);
    }
  });
});
