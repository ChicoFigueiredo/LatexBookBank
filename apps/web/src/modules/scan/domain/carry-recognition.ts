import { isBoxGroup } from "./box-reading";
import type { ScanItem } from "./scan-item";

/**
 * Retomar não joga fora o que a visão já leu.
 *
 * A retomada refaz a proposta do zero (`replaceItems`: as páginas gravadas são relidas e os itens recriados, com ids
 * novos), e o item novo nasce sem `mathResult`. Numa varredura de 1.562 leituras (a *Geometría*, ~6 h de placa de
 * vídeo), uma falha depois da leitura obrigava a lê-las todas de novo; o *Solucionario* perdeu assim ~1.190.
 *
 * O reconhecimento volta ao item novo **onde nada mudou**: a mesma chave, o mesmo tipo, o mesmo texto e os mesmos
 * recortes. É a leitura de *aquele* recorte; se qualquer um dos quatro mudou (o perfil foi ajustado, o OCR leu de
 * outro jeito), a leitura antiga é de outra coisa, e o item volta para a visão.
 *
 * Só o que o reconhecimento produziu atravessa: o `mathResult`, o diagnóstico que ele deixou e o veredito da passada
 * de estrutura (que também é uma leitura da visão, presa ao enunciado). Decisão de gente (aceitar, rejeitar, texto
 * revisado) não é tratada aqui: a proposta só é refeita antes da revisão.
 *
 * Duas coisas **não** atravessam, de propósito:
 * - `boxReconciled` da caixa de exercícios: a caixa com leitura e sem essa marca é repartida de novo pela passada
 *   (`reconcileBoxReadings`), sem chamar a visão, e as questões criadas voltam a nascer dela;
 * - a leitura das questões repartidas da caixa (`boxRead`): é fatia da leitura da caixa, e a repartição a refaz.
 */

/** As chaves do veredito da passada de estrutura (domain/structure-verdict.ts). */
const VERDICT_KEYS = ["structureHash", "structureNature", "structureLabels", "structureConfidence", "structureOutcome"] as const;

const sameShape = (a: ScanItem, b: ScanItem): boolean =>
  a.key === b.key && a.kind === b.kind && a.text === b.text && JSON.stringify(a.regions) === JSON.stringify(b.regions);

/** A leitura da questão que veio da fatia da caixa inteira: quem a refaz é a repartição, não a retomada. */
const isBoxSlice = (item: ScanItem): boolean => item.kind === "QUESTION" && item.metadata["boxRead"] !== undefined;

export interface CarriedRecognition {
  /** Os itens novos que ganharam a leitura de volta (só os que mudaram). */
  readonly changed: readonly ScanItem[];
  /** Quantas leituras antigas voltaram para o item novo. */
  readonly carried: number;
  /** Quantas leituras antigas ficaram sem item que as receba (a chave, o texto ou os recortes mudaram): voltam à visão. */
  readonly dropped: number;
}

export function carryRecognition(previous: readonly ScanItem[], fresh: readonly ScanItem[]): CarriedRecognition {
  const byKey = new Map(fresh.map((item) => [item.key, item]));
  const changed: ScanItem[] = [];
  let carried = 0;
  let dropped = 0;

  for (const old of previous) {
    const read = old.mathResult !== null;
    const verdict = VERDICT_KEYS.some((key) => old.metadata[key] !== undefined);
    if ((!read && !verdict) || (read && isBoxSlice(old))) continue;

    const item = byKey.get(old.key);
    if (!item || !sameShape(old, item) || item.reviewState === "REJECTED") {
      if (read) dropped++;
      continue;
    }

    const metadata = { ...item.metadata };
    for (const key of VERDICT_KEYS) if (old.metadata[key] !== undefined) metadata[key] = old.metadata[key]!;
    if (isBoxGroup(item)) delete metadata["boxReconciled"];

    changed.push(
      read
        ? {
            ...item,
            mathResult: old.mathResult,
            diagnostic: old.diagnostic,
            // A saída do modelo é candidata, não conteúdo: o item sugerido volta a pedir revisão (a mesma regra da passada).
            reviewState: item.reviewState === "AUTO_ACCEPTABLE" ? "NEEDS_REVIEW" : item.reviewState,
            metadata,
          }
        : { ...item, metadata },
    );
    if (read) carried++;
  }

  return { changed, carried, dropped };
}
