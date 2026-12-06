import { StructureArbiterService, type ArbitrationCache, type StructureClassifier } from "@modules/recognition/application/arbitrate-structure";
import { resolveDoubtful, type Arbitration } from "@modules/questions/domain/subquestion-arbitration";
import { doubtfulQuestions, type ApprovalProfile } from "@modules/scan/domain/approval-plan";
import { captureProfile } from "@modules/scan/domain/profiles";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { verdictMetadata, verdictOf } from "@modules/scan/domain/structure-verdict";

import type { NormalizedBox } from "@/shared/geometry/normalized-box";

import type { OpenedPdf } from "./pdf-document";
import type { StructurePass } from "./run-scan";
import type { ScanRun } from "./scan-store";

/**
 * A passada de estrutura: a IA de visão olha o recorte de cada questão que o divisor não decidiu
 * pelo texto (`doubtful`, ADR 0012) e diz se a lista de letras é de subquestões, de alternativas ou
 * de nada.
 *
 * Roda **antes** da aprovação, que é uma transação de banco e não chama a rede. O que a IA
 * respondeu fica no `metadata` do item (`domain/structure-verdict.ts`), e o plano da aprovação o
 * usa com a mesma regra conservadora do script de correção (`resolveDoubtful`): confiança mínima e
 * rótulos que casam com os marcadores do texto. A IA só classifica; o texto vem da camada do PDF.
 *
 * Roda depois do reconhecimento matemático, porque o veredito vale para o enunciado que a
 * aprovação montaria — com o LaTeX do reconhecimento — e a impressão digital dele é a chave.
 */

/** Um recorte da questão no PDF, na ordem de leitura. */
export interface StructureCrop {
  readonly mimeType: "image/png";
  readonly data: Uint8Array;
}

/** Pergunta ao modelo de visão: a porta que a infraestrutura implementa. Falha de rede lança. */
export interface StructureAsker {
  ask(input: { readonly crops: readonly StructureCrop[]; readonly statementLatex: string }): Promise<Arbitration | null>;
}

const DPI = 130;
/** Mais que isto num recorte é um capítulo inteiro, não uma questão. */
const MAX_REGIONS = 4;

/** A chave do cache: a questão pelo lugar dela no PDF — a mesma questão, em outra execução, acha a resposta. */
export const scanArbitrationId = (run: Pick<ScanRun, "sourceAssetId">, item: ScanItem): string =>
  `scan:${run.sourceAssetId}:p${item.pageNumber}:${item.number ?? item.originalLabel ?? item.key}`;

/** O mesmo perfil que a aprovação usa: o vivo, ou o retrato do dia da varredura. */
const profileOf = (run: ScanRun): ApprovalProfile | null => {
  const live = captureProfile(run.profileId);
  if (live) return { id: live.id, version: live.version, defaultQuestionType: live.settings.defaultQuestionType };
  return run.profileSnapshot
    ? { id: run.profileId, version: run.profileVersion, defaultQuestionType: run.profileSnapshot.defaultQuestionType }
    : null;
};

export function createStructurePass(deps: {
  readonly providerId: string;
  readonly model: string;
  readonly asker: StructureAsker;
  /** O cache das respostas; aberto a cada execução, para não ler o arquivo à toa. */
  readonly cache: () => ArbitrationCache;
}): StructurePass {
  return {
    providerId: deps.providerId,
    model: deps.model,
    async run({ run, items, pdf, save, cancelled, progress, thermal }) {
      const profile = profileOf(run);
      if (!profile) return { calls: 0, warnings: [] };

      // Sem veredito para o enunciado de agora: o que já foi perguntado não se pergunta de novo.
      const pending = doubtfulQuestions({ items, profile }).filter(
        (entry) => verdictOf(entry.item.metadata, entry.input.statementLatex) === null,
      );
      if (pending.length === 0) return { calls: 0, warnings: [] };

      const byId = new Map(pending.map((entry) => [entry.item.id, entry.item]));
      const classifier: StructureClassifier = {
        async classify({ nodeId, statementLatex }) {
          const item = byId.get(nodeId);
          if (!item) throw new Error("questão fora da lista");
          const crops = await cropsOf(pdf, item);
          if (crops.length === 0) throw new Error("o item não tem região para recortar");
          return deps.asker.ask({ crops, statementLatex });
        },
      };
      const arbiter = new StructureArbiterService(classifier, deps.cache());

      let calls = 0;
      let failures = 0;
      let firstError: string | null = null;
      await progress?.(0, pending.length);

      for (const [index, entry] of pending.entries()) {
        if (await cancelled()) break;
        if (index > 0) await progress?.(index, pending.length);
        // A autopausa térmica (ADR 0016): espera aqui, entre um item e outro, e não no meio dele.
        if (thermal && (await thermal.wait()) === "cancelled") break;

        const answer = await arbiter.arbitrate({
          nodeId: entry.item.id,
          questionId: scanArbitrationId(run, entry.item),
          statementLatex: entry.input.statementLatex,
        });
        if (!answer.cached) {
          calls++;
          await thermal?.rest();
        }
        if (answer.arbitration === null) {
          // Sem resposta não grava nada: a próxima passada pergunta de novo.
          failures++;
          firstError ??= answer.error ?? "sem resposta";
          continue;
        }

        const { outcome } = resolveDoubtful(entry.input, entry.decision, answer.arbitration);
        await save({
          upserts: [{ ...entry.item, metadata: { ...entry.item.metadata, ...verdictMetadata(entry.input.statementLatex, answer.arbitration, outcome === "resolved" ? "resolved" : "denied") } }],
          deletedIds: [],
        });
      }

      await progress?.(pending.length, pending.length);
      return {
        calls,
        warnings:
          failures > 0
            ? [`${failures} questões com lista duvidosa ficaram sem resposta da IA de visão (${firstError}): seguem marcadas para revisão.`]
            : [],
      };
    },
  };
}

/** As regiões do item, uma imagem cada, em ordem de leitura. */
async function cropsOf(pdf: OpenedPdf, item: ScanItem): Promise<StructureCrop[]> {
  const crops: StructureCrop[] = [];
  for (const region of item.regions.slice(0, MAX_REGIONS)) {
    const box: NormalizedBox = region.box;
    crops.push({ mimeType: "image/png", data: await pdf.renderRegion(region.pageNumber, box, DPI) });
  }
  return crops;
}
