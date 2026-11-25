/**
 * A execução do scan (§39, §47–§49 do prompt 03, D49, D53).
 *
 * Uma varredura longa é uma sequência de estados gravados, não uma requisição: fechar a aba não a
 * interrompe, reiniciar o servidor a deixa parada no último ponto gravado, e cancelar é um estado
 * — o que já foi lido fica.
 */

export const SCAN_RUN_STATES = [
  "QUEUED",
  "EXTRACTING",
  "ANALYZING_LAYOUT",
  "STRUCTURING",
  "SEMANTIC_REVIEW",
  "CROPPING_FIGURES",
  "RECOGNIZING_MATH",
  "CLASSIFYING_STRUCTURE",
  "READY_FOR_REVIEW",
  "APPROVED",
  // O perfil de captura saiu do registro (ADR 0008). Não é falha, é espera: devolver o perfil ao
  // código e pedir de novo continua da página onde parou — `FAILED` faria a execução ser descartada.
  "AWAITING_PROFILE",
  "FAILED",
  "CANCELLED",
] as const;

export type ScanRunState = (typeof SCAN_RUN_STATES)[number];

export const isScanRunState = (value: unknown): value is ScanRunState =>
  typeof value === "string" && (SCAN_RUN_STATES as readonly string[]).includes(value);

const IN_PROGRESS: ReadonlySet<ScanRunState> = new Set([
  "QUEUED",
  "EXTRACTING",
  "ANALYZING_LAYOUT",
  "STRUCTURING",
  "SEMANTIC_REVIEW",
  "CROPPING_FIGURES",
  "RECOGNIZING_MATH",
  "CLASSIFYING_STRUCTURE",
]);

export const isInProgress = (state: ScanRunState): boolean => IN_PROGRESS.has(state);

/** Estados em que a proposta existe e pode ser revisada. */
export const isReviewable = (state: ScanRunState): boolean =>
  state === "READY_FOR_REVIEW" || state === "APPROVED";

export const SCAN_RUN_LABELS: Readonly<Record<ScanRunState, string>> = {
  QUEUED: "na fila",
  EXTRACTING: "lendo páginas",
  ANALYZING_LAYOUT: "medindo layout",
  STRUCTURING: "montando a estrutura",
  SEMANTIC_REVIEW: "consultando a IA",
  CROPPING_FIGURES: "recortando as figuras",
  RECOGNIZING_MATH: "reconhecendo a matemática",
  CLASSIFYING_STRUCTURE: "conferindo a estrutura das questões",
  READY_FOR_REVIEW: "pronta para revisar",
  APPROVED: "aprovada",
  AWAITING_PROFILE: "à espera do perfil",
  FAILED: "falhou",
  CANCELLED: "cancelada",
};

/**
 * A versão do motor. Muda quando a mesma entrada passa a produzir outra proposta.
 *
 * `@2`: a figura deixou de engolir a linha que o perfil protege. Mudou proposta de verdade — o
 * *Fundamentos* passou de dez capítulos sem título para os dez capítulos do livro —, e por isso a
 * chave antiga não pode mais reabrir uma execução como se fosse a mesma coisa.
 *
 * `@3`: o parágrafo que emenda num título sem nome vai para o texto, e o texto guarda o negrito
 * (D76). O item de teoria "1. Chama-se proposição…" perdia a primeira frase.
 *
 * `@4`: as zonas de respostas deixam de ser puladas — cada resposta vira um item, que a aprovação
 * leva à questão do mesmo número (D77).
 *
 * `@5`: a figura é de quem começou antes dela, ou de quem começa ao lado — e não de quem começa
 * logo abaixo. No vol. 1, 81 das 696 figuras mudam de dono: o diagrama da resposta 21 ia para a
 * 22, os gráficos do exercício 144 para a seção seguinte. E o fundo com parágrafos dentro deixa de
 * ser traço de figura: a LEITURA da p. 211 e a solução da p. 111 voltam a ser texto.
 *
 * `@6`: o NUL que a fonte entrega no lugar do "<" vira um caractere da área privada. O banco
 * cortava o texto do item no NUL: 39 linhas de 12 páginas do vol. 1 paravam no meio.
 *
 * `@7`: o ASCII que a fonte MathematicalPi entrega ("5" no lugar de "=") vira símbolo ilegível, e
 * o item vai ao modelo. Nos vols. 3 a 8 e 10 do Fundamentos, milhares de contas saíam trocadas.
 *
 * `@8`: o expoente e a fração em fonte de texto — corpo menor, fora da linha — contam como
 * matemática. No gabarito do vol. 5, "5¹⁰" saía "510" e a resposta não ia ao modelo.
 *
 * `@9`: o recorte do item fecha antes do vizinho na mesma altura. Na grade de exercícios (vol. 8,
 * p. 137) e na linha com duas respostas (vol. 6, p. 214), o recorte da coluna inteira levava os
 * dois itens ao modelo, e o 122 saía com o enunciado do 127.
 *
 * `@10`: a fração no corpo do texto com a barra desenhada manda o item ao modelo. "L/2" na fonte
 * do texto saía "L 2" (vol. 4, questão 73); no vol. 9, 175 itens a mais vão ao modelo.
 */
export const ENGINE_VERSION = "scan-engine@10";

export type MathRecognitionPolicy = "never" | "auto" | "always";

export interface ScanSettings {
  readonly pageFrom: number;
  /** `null` é "até o fim"; a execução descobre o número ao abrir o PDF. */
  readonly pageTo: number | null;
  readonly useAi: boolean;
  readonly recognizeMath: MathRecognitionPolicy;
}

export class InvalidScanSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidScanSettingsError";
  }
}

export function normalizeSettings(input: {
  readonly pageFrom?: unknown;
  readonly pageTo?: unknown;
  readonly useAi?: unknown;
  readonly recognizeMath?: unknown;
}): ScanSettings {
  const pageFrom = input.pageFrom === undefined || input.pageFrom === null ? 1 : Number(input.pageFrom);
  const pageTo =
    input.pageTo === undefined || input.pageTo === null || input.pageTo === "" ? null : Number(input.pageTo);

  if (!Number.isInteger(pageFrom) || pageFrom < 1) {
    throw new InvalidScanSettingsError("A página inicial precisa ser um inteiro a partir de 1.");
  }
  if (pageTo !== null && (!Number.isInteger(pageTo) || pageTo < pageFrom)) {
    throw new InvalidScanSettingsError("A página final precisa ser um inteiro, e não antes da inicial.");
  }

  const recognizeMath =
    input.recognizeMath === "never" || input.recognizeMath === "always" ? input.recognizeMath : "auto";

  return { pageFrom, pageTo, useAi: input.useAi === true, recognizeMath };
}

/**
 * O que identifica uma execução: o mesmo arquivo, o mesmo perfil na mesma versão, o mesmo motor e
 * a mesma configuração. Em texto canônico — as chaves em ordem fixa —, para que o hash não dependa
 * de quem montou o objeto.
 */
export function runKeySource(input: {
  readonly sourceSha256: string;
  readonly profileId: string;
  readonly profileVersion: number;
  readonly engineVersion: string;
  readonly settings: ScanSettings;
}): string {
  const { settings } = input;
  return JSON.stringify([
    input.sourceSha256,
    `${input.profileId}@${input.profileVersion}`,
    input.engineVersion,
    settings.pageFrom,
    settings.pageTo,
    settings.useAi,
    settings.recognizeMath,
  ]);
}

/** Sem batimento há mais que isto, uma execução "em andamento" foi interrompida. */
export const HEARTBEAT_TIMEOUT_MS = 90_000;

/**
 * Interrompida: em andamento no banco, e ninguém cuidando dela. O batimento anterior ao início
 * deste processo já responde — o servidor reiniciou no meio —, sem esperar o prazo vencer.
 */
export function isInterrupted(
  run: { readonly state: ScanRunState; readonly heartbeatAt: Date | null; readonly createdAt: Date },
  clock: { readonly runningHere: boolean; readonly now: Date; readonly processStartedAt: Date },
): boolean {
  if (!isInProgress(run.state) || clock.runningHere) return false;
  const last = run.heartbeatAt ?? run.createdAt;
  return (
    last.getTime() < clock.processStartedAt.getTime() ||
    clock.now.getTime() - last.getTime() > HEARTBEAT_TIMEOUT_MS
  );
}
