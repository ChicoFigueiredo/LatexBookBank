import type { AcervoCellSource, AcervoRequest, AcervoResponse } from "../domain/acervo";

/**
 * O que o envio ao Acervo de Células precisa de fora: o cliente HTTP e o banco (a fila de saída).
 */

/**
 * O resultado de um pedido. `transient` é rede ou 5xx depois de todas as tentativas; `too-large` é o
 * 413 (o JSON passa de 2 MB); `refused` é 400, 403, 404, 422 e qualquer outro 4xx: não se repete.
 */
export type RegisterOutcome =
  | { readonly kind: "ok"; readonly response: AcervoResponse }
  | { readonly kind: "too-large" }
  | { readonly kind: "refused"; readonly status: number; readonly message: string }
  | { readonly kind: "transient"; readonly message: string };

export interface AcervoClient {
  register(request: AcervoRequest): Promise<RegisterOutcome>;
}

export type EnvioState = "PENDENTE" | "ENVIADA" | "ERRO";
export type EnvioErrorKind = "RECUSADO" | "SEM_MAPEAMENTO" | "INVALIDO";

/** O que a fila sabe de uma célula, para saber o que reenviar. */
export interface QueueRow {
  readonly cellId: string;
  readonly nodeId: string;
  readonly chave: string;
  readonly chapter: number;
  readonly state: EnvioState;
  readonly errorKind: EnvioErrorKind | null;
  readonly payloadHash: string;
}

/** Uma célula que o app já quer na fila (o que `reconcile` compara com a linha existente). */
export interface QueueEntry {
  readonly cellId: string;
  readonly nodeId: string;
  readonly chave: string;
  readonly chapter: number;
  readonly payloadHash: string;
  /** A célula não cabe no acervo: vira `ERRO` / `INVALIDO` com este motivo. */
  readonly invalid?: string;
}

export interface SentRecord {
  readonly cellId: string;
  readonly hash: string;
  readonly notebookId: string;
  readonly versao: number;
  readonly versaoNova: boolean;
  readonly execucao: string | null;
}

export interface QueueScope {
  readonly publicationId: string;
  /** Só um capítulo (o número do livro). */
  readonly chapter?: number;
  /** Só um item (a questão, pelo nó). */
  readonly nodeId?: string;
}

export interface QueueFilter extends QueueScope {
  /** Inclui as que o acervo recusou (400, 403, 404, 422), para tentar de novo de propósito. */
  readonly includeRefused?: boolean;
}

export interface PublicationInfo {
  readonly title: string;
  /** O título de cada capítulo (`Cap. I Noções de lógica`) pelo número do capítulo. */
  readonly chapterTitles: ReadonlyMap<number, string>;
}

export interface ConfirmCellsInput {
  readonly nodeId: string;
  readonly by: string;
  readonly at: Date;
  /** As posições das células do item a confirmar; sem elas, todas as de cálculo. */
  readonly positions?: readonly number[];
}

export interface AcervoStore {
  /** As células de cálculo com nível (Conferida ou Confirmada), prontas para virar pedido. */
  eligibleCells(scope: QueueScope): Promise<readonly AcervoCellSource[]>;
  /** Põe na fila o que é novo ou mudou desde o último envio; devolve quantas ficaram pendentes. */
  reconcile(publicationId: string, entries: readonly QueueEntry[]): Promise<number>;
  /** As linhas a enviar: pendentes, e as com erro que vale tentar de novo. */
  queue(filter: QueueFilter): Promise<readonly QueueRow[]>;
  /** As publicações que têm algo a enviar. */
  publicationsWithQueue(includeRefused: boolean): Promise<readonly string[]>;
  publicationInfo(publicationId: string): Promise<PublicationInfo | null>;
  markSent(publicationId: string, records: readonly SentRecord[]): Promise<void>;
  markError(publicationId: string, cellIds: readonly string[], kind: EnvioErrorKind, message: string): Promise<void>;
  /** Falha de rede: a célula segue pendente, com a última falha anotada. */
  markRetry(publicationId: string, cellIds: readonly string[], message: string): Promise<void>;
  /** Marca o nível Confirmada nas células de cálculo do item. Devolve a publicação e quantas foram. */
  confirmCells(input: ConfirmCellsInput): Promise<{ readonly publicationId: string; readonly confirmed: number } | null>;
}
