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
  /** Dessas leituras levadas, quantas foram pelo recorte (`byRegions`) e não pela chave. */
  readonly byRegion: number;
}

/**
 * O recorte do item, arredondado: a página e a caixa (x, y, largura, altura) de cada região. É o que o item *é* na
 * página; a chave e o texto mudam quando o perfil ou a camada de texto mudam, o recorte não.
 */
const regionSignature = (item: ScanItem): string =>
  item.regions.map((region) => `${region.pageNumber}:${[region.box.x, region.box.y, region.box.width, region.box.height].map((v) => v.toFixed(3)).join(",")}`).join("|");

/** O texto sem espaço nem o marcador de ilegível (U+F8FF e a área privada), para comparar a camada de duas varreduras. */
const bare = (text: string): string => text.replace(/[\s\ue000-\uf8ff]+/gu, "");

/** O parecido entre dois textos, de 0 a 1 (Dice sobre os pares de caracteres, sem espaço). */
export function textLikeness(a: string, b: string): number {
  const left = bare(a);
  const right = bare(b);
  if (left === right) return 1;
  const pairs = (text: string): Map<string, number> => {
    const counts = new Map<string, number>();
    for (let at = 0; at < text.length - 1; at++) counts.set(text.slice(at, at + 2), (counts.get(text.slice(at, at + 2)) ?? 0) + 1);
    return counts;
  };
  const one = pairs(left);
  const two = pairs(right);
  let common = 0;
  for (const [pair, count] of one) common += Math.min(count, two.get(pair) ?? 0);
  const total = Math.max(0, left.length - 1) + Math.max(0, right.length - 1);
  return total === 0 ? 0 : (2 * common) / total;
}

/** Quanto o texto das duas varreduras pode diferir para a leitura ainda ser a *daquele* recorte (só a camada mudou). */
export const SAME_REGION_LIKENESS = 0.8;

export interface CarryOptions {
  /**
   * Depois do casamento exato, o que sobrou casa pelo **recorte** (mesmo tipo, mesma página e mesma caixa) quando o
   * texto ainda é parecido. Serve quando a camada de texto mudou de uma varredura para a outra (o decodificador de
   * símbolos, o espaço em torno do hífen) e a chave, que conta itens, deslizou junto: a leitura é da imagem do
   * recorte, e a imagem é a mesma. A retomada não liga isto (ela refaz a *mesma* varredura); a aplicação do cache de
   * outra varredura (`scripts/larson-calculo.ts`) liga.
   */
  readonly byRegions?: boolean;
}

export function carryRecognition(previous: readonly ScanItem[], fresh: readonly ScanItem[], options: CarryOptions = {}): CarriedRecognition {
  const byKey = new Map(fresh.map((item) => [item.key, item]));
  const byRegions = new Map<string, ScanItem[]>();
  if (options.byRegions) {
    for (const item of fresh) {
      const at = `${item.kind}|${regionSignature(item)}`;
      byRegions.set(at, [...(byRegions.get(at) ?? []), item]);
    }
  }
  const taken = new Set<string>();
  const changed: ScanItem[] = [];
  let carried = 0;
  let dropped = 0;
  let byRegion = 0;

  const accept = (old: ScanItem, item: ScanItem, read: boolean): void => {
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
    taken.add(item.id);
    if (read) carried++;
  };

  const later: ScanItem[] = [];
  for (const old of previous) {
    const read = old.mathResult !== null;
    const verdict = VERDICT_KEYS.some((key) => old.metadata[key] !== undefined);
    if ((!read && !verdict) || (read && isBoxSlice(old))) continue;

    const item = byKey.get(old.key);
    if (!item || !sameShape(old, item) || item.reviewState === "REJECTED") {
      if (options.byRegions) later.push(old);
      else if (read) dropped++;
      continue;
    }
    accept(old, item, read);
  }

  // O segundo passo: o que a chave não casou, o recorte casa (o item que a chave já levou não recebe outra leitura).
  for (const old of later) {
    const read = old.mathResult !== null;
    const candidates = (byRegions.get(`${old.kind}|${regionSignature(old)}`) ?? []).filter((item) => !taken.has(item.id) && item.reviewState !== "REJECTED");
    const item = candidates.sort((a, b) => textLikeness(b.text, old.text) - textLikeness(a.text, old.text))[0];
    if (!item || textLikeness(item.text, old.text) < SAME_REGION_LIKENESS) {
      if (read) dropped++;
      continue;
    }
    accept(old, item, read);
    if (read) byRegion++;
  }

  return { changed, carried, dropped, byRegion };
}
