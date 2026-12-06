import "server-only";

import { storage } from "@infrastructure/composition";
import { env, inheritedEnv } from "@/shared/config/env";

import { thermalGuard } from "@modules/thermal/infrastructure/thermal-deps";

import { InProcessOcrJobs } from "./in-process-ocr-jobs";
import { OcrmypdfEngine } from "./ocrmypdf-engine";
import { PrismaOcrStore } from "./prisma-ocr-store";

/**
 * As peças do OCR para as rotas e para a página do livro. O storage vem da raiz de composição; o
 * motor lê a pasta dos idiomas e o paralelismo do ambiente.
 */

const holder = globalThis as typeof globalThis & { __latexbookbankOcrEngine?: OcrmypdfEngine };

export function ocrDeps() {
  const { ocrTessdataDir, ocrJobs } = env();
  // Um motor por processo: ele guarda a última sonda (o `ocrmypdf --version` custa meio segundo).
  const engine = (holder.__latexbookbankOcrEngine ??= new OcrmypdfEngine({
    baseEnv: inheritedEnv(),
    tessdataDir: ocrTessdataDir,
    jobs: ocrJobs,
  }));

  return { store: new PrismaOcrStore(), storage: storage(), engine, jobs: new InProcessOcrJobs(), thermal: thermalGuard() };
}
