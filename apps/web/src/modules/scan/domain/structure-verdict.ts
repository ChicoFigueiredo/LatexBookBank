import { parseArbitration, type Arbitration } from "@modules/questions/domain/subquestion-arbitration";

import type { ItemMetadataValue } from "./proposal";
import type { ScanItem } from "./scan-item";

/**
 * O veredito da IA de visão sobre a lista de letras de uma questão (`doubtful` do divisor, ADR 0012),
 * guardado no item do scan para a aprovação o usar.
 *
 * A aprovação é uma transação de banco e não chama a rede: a pergunta à IA acontece **antes**, na
 * passada de estrutura, e o que ela respondeu mora no `metadata` do item — o mesmo lugar do que o
 * perfil e o motor sabem e o acervo não precisa guardar em coluna. Metadado só guarda valor plano
 * (texto, número, lista de texto), então o veredito vai em chaves soltas.
 *
 * O veredito vale para **o enunciado que a IA viu**. Quem edita o texto na revisão, ou reconhece a
 * matemática de novo, muda o enunciado, e a resposta antiga não vale mais: a impressão digital do
 * enunciado (`structureHash`) é o que diz isso, e o veredito de outro enunciado é ignorado.
 */

const HASH = "structureHash";
const NATURE = "structureNature";
const LABELS = "structureLabels";
const CONFIDENCE = "structureConfidence";
const OUTCOME = "structureOutcome";

export type VerdictOutcome = "resolved" | "denied";

/** Impressão digital do enunciado (cyrb53): pura, sem `node:crypto`, para valer também no navegador. */
export function statementHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** O metadado de um veredito: o que a IA respondeu, para qual enunciado, e o que isso mudou. */
export function verdictMetadata(
  statementLatex: string,
  arbitration: Arbitration,
  outcome: VerdictOutcome,
): Readonly<Record<string, ItemMetadataValue>> {
  return {
    [HASH]: statementHash(statementLatex),
    [NATURE]: arbitration.natureza,
    [LABELS]: arbitration.rotulos,
    [CONFIDENCE]: arbitration.confianca,
    [OUTCOME]: outcome,
  };
}

/** O metadado sem o veredito: o item volta a ser candidato à pergunta. */
export function withoutVerdict(metadata: ScanItem["metadata"]): ScanItem["metadata"] {
  const { [HASH]: _hash, [NATURE]: _nature, [LABELS]: _labels, [CONFIDENCE]: _confidence, [OUTCOME]: _outcome, ...rest } = metadata;
  return rest;
}

/**
 * O que a IA respondeu para **este** enunciado, ou `null` quando o item não tem veredito, ou o
 * enunciado mudou depois dele.
 */
export function verdictOf(metadata: ScanItem["metadata"], statementLatex: string): Arbitration | null {
  if (metadata[HASH] !== statementHash(statementLatex)) return null;
  return parseArbitration({ natureza: metadata[NATURE], rotulos: metadata[LABELS], confianca: metadata[CONFIDENCE] });
}

/** Os duvidosos que a IA resolveu e os que negou, entre os itens que não foram rejeitados. */
export interface StructureTally {
  readonly resolved: number;
  readonly denied: number;
}

export function structureTally(items: readonly Pick<ScanItem, "metadata" | "reviewState">[]): StructureTally {
  let resolved = 0;
  let denied = 0;
  for (const item of items) {
    if (item.reviewState === "REJECTED") continue;
    if (item.metadata[OUTCOME] === "resolved") resolved++;
    else if (item.metadata[OUTCOME] === "denied") denied++;
  }
  return { resolved, denied };
}
