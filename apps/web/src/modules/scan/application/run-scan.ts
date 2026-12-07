import { asStorageKey, type StorageProvider } from "@shared/ports/storage-provider";

import { buildLinesWith } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { applyInheritedReview } from "@modules/scan/domain/inherit-review";
import { carryRecognition } from "@modules/scan/domain/carry-recognition";
import { buildProposal } from "@modules/scan/domain/structure";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import type { MathRecognitionPolicy } from "@modules/scan/domain/scan-run";

import type { ThermalGate } from "@modules/thermal/application/thermal-guard";

import type { OpenedPdf, PdfDocumentOpener } from "./pdf-document";
import type { FigurePass } from "./figure-pass";
import { passesFor, type PassCounters } from "./scan-pass";
import type { ScanItemChanges, ScanRun, ScanStore } from "./scan-store";
import { profileMismatchWarning } from "./suggest-profile";

/**
 * O laço do scan (D49): ler página a página gravando o ponto de parada, montar a proposta, e só
 * então chamar IA e reconhecimento — nessa ordem, a do §14 do prompt 03.
 *
 * **Retomar é chamar de novo.** O laço começa na página seguinte à última gravada; a montagem
 * roda sobre as páginas guardadas, sem reabrir o que já foi lido. Cancelar é conferido a cada
 * página e a cada item; o que já foi gravado fica.
 *
 * **Falhar não destrói trabalho** (§63): as páginas lidas continuam gravadas, e a execução fica
 * `FAILED` com a mensagem — retomar recomeça do ponto de parada.
 */

/** Avisa quanto da etapa já foi: a tela mostra, e o aviso serve de batimento. */
export type StepProgress = (done: number, total: number) => Promise<void>;

/**
 * A autopausa térmica vista por uma passada (ADR 0016). Só as passadas que chamam a IA a usam.
 *
 * `wait` volta quando a máquina pode trabalhar, ou quando a execução foi cancelada enquanto
 * esperava; a pausa **não** é falha, não perde o que já foi lido e não marca item algum.
 * `rest` é o descanso curto entre duas chamadas à IA.
 */
export interface PassThermal {
  wait(): Promise<"clear" | "cancelled">;
  rest(): Promise<void>;
}

/** A passada de desempate pela IA (D52). Recebe os itens gravados e devolve só os que mudou. */
export interface SemanticPass {
  readonly providerId: string;
  readonly model: string;
  run(input: {
    readonly run: ScanRun;
    readonly items: readonly ScanItem[];
    readonly cancelled: () => Promise<boolean>;
    readonly progress?: StepProgress;
    readonly thermal?: PassThermal;
    /** Avisos que a passada devolve sem falhar — o silêncio era o pior desfecho (ADR 0008). */
  }): Promise<{ readonly changed: readonly ScanItem[]; readonly calls: number; readonly warnings?: readonly string[] }>;
}

/** O reconhecimento matemático sob medida (D52, §22). */
export interface MathPass {
  readonly providerId: string;
  readonly model: string;
  run(input: {
    readonly run: ScanRun;
    readonly items: readonly ScanItem[];
    /**
     * As figuras da execução, para mascarar no recorte do texto em volta (D78). Sem elas, valem as
     * figuras de `items` — que é o caso da varredura, e não o do item reprocessado sozinho.
     */
    readonly figures?: readonly ScanItem[];
    readonly pdf: OpenedPdf;
    readonly policy: MathRecognitionPolicy;
    readonly save: (changes: ScanItemChanges) => Promise<void>;
    readonly cancelled: () => Promise<boolean>;
    readonly progress?: StepProgress;
    /** As chamadas feitas até agora nesta passada, a cada item: o contador sobrevive ao cancelamento. */
    readonly tally?: (calls: number) => Promise<void>;
    readonly thermal?: PassThermal;
  }): Promise<{ readonly calls: number; readonly warnings: readonly string[] }>;
}

/**
 * A passada de estrutura (ADR 0012): a IA de visão olha as listas de letras que o divisor não
 * decidiu pelo texto, e o veredito fica no item para a aprovação usar.
 */
export interface StructurePass {
  readonly providerId: string;
  readonly model: string;
  run(input: {
    readonly run: ScanRun;
    readonly items: readonly ScanItem[];
    readonly pdf: OpenedPdf;
    readonly save: (changes: ScanItemChanges) => Promise<void>;
    readonly cancelled: () => Promise<boolean>;
    readonly progress?: StepProgress;
    readonly thermal?: PassThermal;
  }): Promise<{ readonly calls: number; readonly warnings: readonly string[] }>;
}

export interface RunScanDeps {
  readonly store: ScanStore;
  readonly storage: StorageProvider;
  readonly opener: PdfDocumentOpener;
  readonly sourceKey: (assetId: string) => Promise<string | null>;
  readonly semantic?: SemanticPass | null;
  /** O recorte das figuras (D58). Ausente, a proposta traz as figuras sem arquivo. */
  readonly figures?: FigurePass | null;
  readonly math?: MathPass | null;
  /** Depois do reconhecimento matemático: o veredito vale para o enunciado que ele deixou. */
  readonly structure?: StructurePass | null;
  /** A autopausa térmica (ADR 0016). Ausente, as passadas de IA não esperam nada. */
  readonly thermal?: ThermalGate | null;
  readonly now?: () => Date;
}

export async function runScan(deps: RunScanDeps, runId: string): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const { store } = deps;

  const initial = await store.findRun(runId);
  if (!initial) return;
  if (["READY_FOR_REVIEW", "APPROVED", "CANCELLED"].includes(initial.state)) return;

  const profile = captureProfile(initial.profileId);
  const cancelled = async () => (await store.findRun(runId))?.cancelRequested ?? true;
  const stop = async () => {
    await store.updateRun(runId, { state: "CANCELLED", finishedAt: now(), heartbeatAt: now() });
  };

  let pdf: OpenedPdf | null = null;

  try {
    /*
      Perfil que saiu do registro não é falha da varredura (ADR 0008).

      `FAILED` seria o pior desfecho possível: `startScan` recusa reabrir execução que falhou,
      então pedir de novo criaria outra do zero e as páginas já lidas iriam embora — e o perfil
      costuma voltar, porque o caso comum é renomear, não remover. À espera, a chave continua
      valendo e retomar recomeça na página seguinte à última lida.
    */
    if (!profile) {
      await store.updateRun(runId, {
        state: "AWAITING_PROFILE",
        error: `O perfil ${initial.profileId} não está mais registrado: a varredura fica à espera dele.`,
        heartbeatAt: now(),
      });
      return;
    }

    await store.updateRun(runId, {
      state: "EXTRACTING",
      error: null,
      startedAt: initial.startedAt ?? now(),
      heartbeatAt: now(),
    });

    const key = await deps.sourceKey(initial.sourceAssetId);
    if (!key) throw new Error("O PDF fonte desta execução não está mais no acervo.");
    const stored = await deps.storage.get(asStorageKey(key));
    pdf = await deps.opener.open(stored.content);

    const lastPage = Math.min(initial.settings.pageTo ?? pdf.pageCount, pdf.pageCount);
    if (initial.pageFrom > lastPage) {
      throw new Error(`O PDF tem ${pdf.pageCount} páginas; o intervalo começa na ${initial.pageFrom}.`);
    }
    if (initial.pageTo !== lastPage) await store.updateRun(runId, { pageTo: lastPage });

    for (let page = Math.max(initial.pageFrom, initial.lastPageRead + 1); page <= lastPage; page++) {
      if (await cancelled()) return await stop();
      const raw = await pdf.readPage(page);
      // O perfil que lê cor (`pixelGraphics`) ganha a página renderizada, e o que ele achou vai nos
      // gráficos dela — para o cache da execução e para a varredura de novo sem reabrir o PDF.
      const colors = profile.pixelGraphics;
      const pixels = colors && pdf.readPixels ? await pdf.readPixels(page, colors.dpi) : null;
      const extra = colors && pixels ? colors.analyze(pixels, raw) : [];
      await store.savePage(runId, extra.length > 0 ? { ...raw, graphics: [...raw.graphics, ...extra] } : raw);
      await store.updateRun(runId, { lastPageRead: page, heartbeatAt: now() });
    }

    if (await cancelled()) return await stop();
    await store.updateRun(runId, { state: "ANALYZING_LAYOUT", heartbeatAt: now() });
    const pages = (await store.loadPages(runId, initial.pageFrom, lastPage)).map(buildLinesWith(profile.decodeSpanText));

    await store.updateRun(runId, { state: "STRUCTURING", heartbeatAt: now() });
    const proposal = buildProposal(pages, profile);
    // Retomar refaz a proposta do zero, e o item novo nasce sem a leitura da visão: o que já foi lido é guardado antes
    // e devolvido onde chave, tipo, texto e recortes batem (`domain/carry-recognition.ts`).
    const earlier = await store.listItems(runId);
    await store.replaceItems(runId, proposal.items);
    const carry = earlier.some((item) => item.mathResult !== null) ? carryRecognition(earlier, await store.listItems(runId)) : null;
    if (carry && carry.changed.length > 0) await store.saveItemChanges(runId, { upserts: carry.changed, deletedIds: [] });

    const progress: StepProgress = async (stepDone, stepTotal) => {
      await store.updateRun(runId, { stepDone, stepTotal, heartbeatAt: now() });
    };

    const warnings = [...proposal.warnings];
    if (carry && (carry.carried > 0 || carry.dropped > 0)) {
      warnings.push(
        `Retomada: ${carry.carried} leituras da visão foram reaproveitadas` +
          (carry.dropped > 0 ? `; ${carry.dropped} não batiam mais com a proposta (chave, texto ou recorte mudou) e voltam à visão.` : "."),
      );
    }

    /*
      Trocar de perfil não joga fora a revisão (`domain/inherit-review.ts`).

      Acontece aqui, logo depois de os itens existirem, porque casar âncoras exige os dois lados
      gravados. O que atravessa é só decisão de gente — aceitar, rejeitar, corrigir texto —, e
      nunca o estado que a máquina produziu, que a varredura nova acabou de produzir de novo.
    */
    if (initial.inheritedFromRunId !== null) {
      const anteriores = await store.listItems(initial.inheritedFromRunId);
      const herdados = applyInheritedReview(anteriores, await store.listItems(runId));
      if (herdados.length > 0) await store.saveItemChanges(runId, { upserts: [...herdados], deletedIds: [] });
      warnings.push(
        `Trocou de perfil: ${herdados.length} de ${anteriores.length} itens revisados foram reaproveitados pela posição no livro. Confira antes de aprovar.`,
      );
    }

    // O perfil escolhido foi o errado? (ADR 0007) A mesma amostra que sugere antes acusa depois.
    const mismatch = profileMismatchWarning(pages, profile);
    if (mismatch) warnings.push(mismatch);

    /*
      As passadas, em ordem e com o mesmo ritual (ARQ-14): conferir o cancelamento, mostrar o
      estado, reler a execução e os itens que a anterior pode ter mudado, rodar, e conferir o
      cancelamento de novo — quem pede para parar no meio de uma passada termina com o que ela já
      gravou, em qualquer uma delas.
    */
    let counters: PassCounters = { figures: 0, aiCalls: 0, mathCalls: 0 };
    const save = async (changes: ScanItemChanges) => {
      await store.saveItemChanges(runId, changes);
      await store.updateRun(runId, { heartbeatAt: now() });
    };

    // O batimento segue durante a pausa térmica: sem ele a execução pareceria interrompida (90 s)
    // e a retomada do outro processo do app a faria rodar duas vezes.
    const thermalGate = deps.thermal ?? null;
    const thermal: PassThermal | undefined = thermalGate
      ? {
          wait: () =>
            thermalGate.waitUntilCool({
              who: `scan:${runId}`,
              cancelled,
              beat: async () => {
                await store.updateRun(runId, { heartbeatAt: now() });
              },
            }),
          rest: () => thermalGate.rest(cancelled),
        }
      : undefined;

    for (const pass of passesFor(deps, initial.settings, proposal.items.some((item) => item.needsMath))) {
      if ("unavailable" in pass) {
        warnings.push(pass.unavailable);
        continue;
      }
      if (await cancelled()) return await stop();
      await store.updateRun(runId, {
        state: pass.state,
        stepDone: 0,
        stepTotal: 0,
        heartbeatAt: now(),
        ...pass.provenance,
      });
      const outcome = await pass.run({
        run: (await store.findRun(runId)) ?? initial,
        items: await store.listItems(runId),
        pdf,
        // Os mesmos bytes que o leitor abriu: o recorte vetorial copia a página de lá.
        bytes: stored.content,
        save,
        cancelled,
        progress,
        ...(thermal ? { thermal } : {}),
        tally: async (partial) => {
          await store.updateRun(runId, partial);
        },
      });
      warnings.push(...outcome.warnings);
      counters = { ...counters, ...outcome.counters };
      if (await cancelled()) return await stop();
    }

    await store.updateRun(runId, {
      state: "READY_FOR_REVIEW",
      metrics: { ...proposal.metrics, figures: counters.figures },
      warnings,
      pageOffset: proposal.pageOffset,
      aiCalls: counters.aiCalls,
      mathCalls: counters.mathCalls,
      finishedAt: now(),
      heartbeatAt: now(),
    });
  } catch (error) {
    await store.updateRun(runId, {
      state: "FAILED",
      error: error instanceof Error ? error.message : String(error),
      finishedAt: now(),
      heartbeatAt: now(),
    });
  } finally {
    await pdf?.close();
  }
}
