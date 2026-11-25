import { createHash } from "node:crypto";

import type { StructureArbiter, ArbiterAnswer } from "@modules/questions/application/correct-subquestions";
import type { Arbitration } from "@modules/questions/domain/subquestion-arbitration";

/**
 * O árbitro de estrutura: pergunta a uma IA de visão, olhando o **recorte** da questão no PDF, se a
 * lista de letras do enunciado é de subquestões, de alternativas ou de nada.
 *
 * Só classifica. A IA nunca escreve o texto da questão: um recorte faz a visão inventar texto, e o
 * texto vem da camada do PDF. O que ela diz entra numa regra conservadora (`resolveDoubtful`).
 *
 * A resposta fica num cache, pela questão e pelo texto do enunciado: reexecutar o script, ou a
 * mesma questão depois de uma interrupção, não paga a IA de novo — e o enunciado que mudou pede outra.
 */

export interface StructureClassifier {
  /** Olha o recorte da questão e classifica. Falha de rede ou de leitura lança. */
  classify(question: { readonly nodeId: string; readonly statementLatex: string }): Promise<Arbitration | null>;
}

export interface ArbitrationCache {
  get(key: string): Arbitration | undefined;
  set(key: string, value: Arbitration): void;
  /** Grava o que mudou. Chamado a cada resposta nova: uma interrupção não perde o que já se pagou. */
  save(): Promise<void>;
}

/** A chave do cache: a questão e o hash do enunciado. */
export function arbitrationKey(questionId: string, statementLatex: string): string {
  return `${questionId}:${createHash("sha256").update(statementLatex).digest("hex").slice(0, 16)}`;
}

export class StructureArbiterService implements StructureArbiter {
  constructor(
    private readonly classifier: StructureClassifier,
    private readonly cache: ArbitrationCache,
  ) {}

  async arbitrate(question: { readonly nodeId: string; readonly questionId: string; readonly statementLatex: string }): Promise<ArbiterAnswer> {
    const key = arbitrationKey(question.questionId, question.statementLatex);
    const known = this.cache.get(key);
    if (known !== undefined) return { arbitration: known, cached: true };

    let arbitration: Arbitration | null;
    try {
      arbitration = await this.classifier.classify({ nodeId: question.nodeId, statementLatex: question.statementLatex });
    } catch (error) {
      // Não vai para o cache: a rede que caiu não é uma resposta, e a próxima execução tenta de novo.
      return { arbitration: null, cached: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (arbitration === null) return { arbitration: null, cached: false, error: "a IA não respondeu no formato pedido" };

    this.cache.set(key, arbitration);
    await this.cache.save();
    return { arbitration, cached: false };
  }
}
