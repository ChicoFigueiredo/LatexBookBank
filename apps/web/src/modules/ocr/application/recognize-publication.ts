import { PublicationNotFoundError } from "@modules/publications/application/manage-publications";
import { isOcrJobActive } from "@modules/ocr/domain/ocr-job";
import { isOcrLanguages, ocrLanguagesFor } from "@modules/ocr/domain/ocr-language";
import { ocrFilename, withOcrMetadata } from "@modules/ocr/domain/ocr-source";
import type { StorageProvider } from "@/shared/ports";
import { asStorageKey } from "@/shared/ports";
import type { ThermalGate } from "@modules/thermal/application/thermal-guard";
import { thermalPauseMessage } from "@modules/thermal/domain/thermal-policy";

import { OcrCancelledError, type OcrAvailability, type OcrEngine } from "./ocr-engine";
import type { OcrJobs } from "./ocr-jobs";
import type { OcrAsset, OcrBook, OcrStore } from "./ocr-store";

/**
 * "Reconhecer texto (OCR)" — a versão pesquisável do PDF fonte (decisão do dono).
 *
 * O livro digitalizado é imagem: a captura lê a camada de texto do PDF, e sem ela não há o que ler.
 * Este caso de uso gera, com o motor, um PDF **da mesma imagem com o texto por baixo** e o põe como
 * PDF fonte. O de antes não se perde: vira o **PDF digitalizado**, e as âncoras e os recortes já feitos
 * continuam apontando para ele — a página tem a mesma geometria nos dois.
 *
 * A troca da fonte é a **última** coisa que acontece, e só com sucesso: o motor devolve um PDF
 * verificado, o arquivo vai para o storage, e então uma transação grava o asset, reclassifica o
 * original e aponta a fonte. Qualquer falha antes disso deixa o livro exatamente como estava.
 */

export class OcrNoSourceError extends Error {
  constructor(readonly publicationId: string) {
    super("Este livro não tem PDF fonte. Anexe um antes de reconhecer o texto.");
    this.name = "OcrNoSourceError";
  }
}

export class OcrUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "OcrUnavailableError";
  }
}

export class InvalidOcrLanguageError extends Error {
  constructor(readonly languages: string) {
    super(`Idioma de OCR inválido: "${languages}". Use códigos como spa ou por+eng.`);
    this.name = "InvalidOcrLanguageError";
  }
}

/** A fonte do livro mudou enquanto o trabalho rodava; trocar agora desfaria a escolha de alguém. */
export class OcrSourceChangedError extends Error {
  constructor() {
    super("O PDF fonte do livro mudou durante o reconhecimento. Nada foi trocado; tente de novo.");
    this.name = "OcrSourceChangedError";
  }
}

/** Não há o que desfazer, ou há um trabalho em curso que deixaria o desfazer pela metade. */
export class OcrRestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrRestoreError";
  }
}

interface Deps {
  readonly store: OcrStore;
  readonly storage: StorageProvider;
  readonly engine: OcrEngine;
  readonly jobs: OcrJobs;
  /** A autopausa térmica (ADR 0016). Ausente, o OCR não espera a máquina esfriar. */
  readonly thermal?: ThermalGate | null;
  readonly now?: () => Date;
}

async function bookOf(store: OcrStore, publicationId: string): Promise<OcrBook> {
  const book = await store.read(publicationId);
  if (book === null) throw new PublicationNotFoundError(publicationId);
  return book;
}

export interface OcrStatus {
  readonly book: OcrBook;
  readonly languages: string;
  readonly availability: OcrAvailability;
  readonly job: ReturnType<OcrJobs["get"]>;
}

/** Tudo o que a tela precisa para decidir o que oferecer. */
export async function getOcrStatus(
  deps: Pick<Deps, "store" | "engine" | "jobs">,
  publicationId: string,
): Promise<OcrStatus> {
  const book = await bookOf(deps.store, publicationId);
  const languages = ocrLanguagesFor(book.language);
  return {
    book,
    languages,
    availability: await deps.engine.check(languages),
    job: deps.jobs.get(publicationId),
  };
}

export interface StartOcrCommand {
  readonly publicationId: string;
  /** Sobrepõe o idioma do livro: `spa`, `por+eng`. */
  readonly languages?: string;
}

export async function startOcr(deps: Deps, command: StartOcrCommand) {
  const running = deps.jobs.get(command.publicationId);
  if (running && isOcrJobActive(running.state)) {
    return { job: running, reused: true };
  }

  const book = await bookOf(deps.store, command.publicationId);
  if (book.source === null) throw new OcrNoSourceError(command.publicationId);

  const languages = command.languages?.trim() || ocrLanguagesFor(book.language);
  if (!isOcrLanguages(languages)) throw new InvalidOcrLanguageError(languages);

  const availability = await deps.engine.check(languages);
  if (!availability.ok) throw new OcrUnavailableError(availability.reason ?? "O OCR não está disponível.");

  // Reconhecer de novo parte do PDF de antes: o que o motor leu na primeira vez não é fonte.
  const source = book.source;
  const input: OcrAsset = book.original ?? source;

  return deps.jobs.start(command.publicationId, languages, async (run) => {
    run.stage("PREPARING");
    const stored = await deps.storage.get(asStorageKey(input.storageKey));
    if (run.signal.aborted) throw new OcrCancelledError();

    const result = await deps.engine.recognize({
      pdf: stored.content,
      languages,
      signal: run.signal,
      onStage: (stage) => run.stage(stage === "RECOGNIZING" ? "RECOGNIZING" : "PREPARING"),
      onProgress: (done, total) => run.progress(done, total),
      ...(deps.thermal
        ? {
            beforeStep: async () => {
              const outcome = await deps.thermal!.waitUntilCool({
                who: `ocr:${command.publicationId}`,
                cancelled: () => run.signal.aborted,
                // O primeiro batimento sai assim que a espera começa: é ele que acende o aviso.
                beat: (status) => run.pause(status.reason === null ? null : thermalPauseMessage(status.reason)),
              });
              run.pause(null);
              if (outcome === "cancelled") throw new OcrCancelledError();
            },
          }
        : {}),
    });
    if (run.signal.aborted) throw new OcrCancelledError();

    // Daqui em diante cancelar não vale mais: o arquivo está pronto e a troca é curta.
    run.stage("SAVING");
    const saved = await deps.storage.put({
      workspaceId: book.workspaceId,
      content: result.pdf,
      mimeType: "application/pdf",
      originalFilename: ocrFilename(input.filename),
    });

    const swapped = await deps.store.swapSource({
      publicationId: command.publicationId,
      workspaceId: book.workspaceId,
      expectedSourceAssetId: source.assetId,
      originalAssetId: input.assetId,
      stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
      filename: ocrFilename(input.filename),
      metadataJson: withOcrMetadata(null, {
        originalAssetId: input.assetId,
        languages,
        engine: result.engine,
        pages: result.pages,
        recognizedPages: result.recognizedPages,
        createdAt: (deps.now?.() ?? new Date()).toISOString(),
      }),
    });

    return { resultAssetId: swapped.assetId };
  });
}

export function cancelOcr(deps: Pick<Deps, "jobs">, publicationId: string): boolean {
  return deps.jobs.cancel(publicationId);
}

/** A fonte volta a ser o PDF digitalizado. A versão pesquisável continua no acervo, como fonte anterior. */
export async function restoreOriginal(
  deps: Pick<Deps, "store" | "jobs">,
  publicationId: string,
): Promise<void> {
  const running = deps.jobs.get(publicationId);
  if (running && isOcrJobActive(running.state)) {
    throw new OcrRestoreError("Há um reconhecimento em andamento. Cancele-o antes de voltar ao PDF digitalizado.");
  }

  const book = await bookOf(deps.store, publicationId);
  if (book.source === null || book.original === null) {
    throw new OcrRestoreError("O PDF fonte deste livro não saiu de um reconhecimento: não há original a restaurar.");
  }

  await deps.store.restoreOriginal({
    publicationId,
    expectedSourceAssetId: book.source.assetId,
    originalAssetId: book.original.assetId,
  });
}
