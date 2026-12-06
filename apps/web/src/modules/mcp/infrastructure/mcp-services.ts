import "server-only";

import { env as appEnv } from "@/shared/config/env";
import { readQuestionState } from "@infrastructure/agent/prisma-question-state";
import { PrismaPatchApplier } from "@infrastructure/agent/prisma-patch-applier";
import { PrismaAssessmentStore } from "@modules/assessments/infrastructure/prisma-assessment-repository";
import { PrismaDocumentTreeRepository } from "@modules/document-tree/infrastructure/prisma-document-tree-repository";
import { PrismaPublicationRepository } from "@modules/publications/infrastructure/prisma-publication-repository";
import { PrismaOptionWriter } from "@modules/questions/infrastructure/prisma-option-writer";
import { PrismaQuestionRepository } from "@modules/questions/infrastructure/prisma-question-repository";
import { PrismaQuestionSearch } from "@modules/questions/infrastructure/prisma-question-search";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";
import { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";

import type { QuestionState } from "@modules/agents/domain/patch-diff";
import { RendererLatexChecker, type LatexChecker } from "./latex-checker";
import { PrismaQuestionReader } from "./prisma-question-reader";
import { readSourceImages, type SourceImages } from "./source-images";

/**
 * Os serviços de que as ferramentas MCP se servem: os **adaptadores dos módulos**, os mesmos que as
 * rotas de `app/api` usam, montados num lugar só (ADR 0015).
 *
 * As ferramentas nunca falam com o banco: cada leitura e cada escrita passa por um caso de uso do
 * módulo dono do assunto, e é assim que valem as regras do domínio — a lixeira, o histórico de
 * revisões, a validação depois de gravar. O que não tinha caso de uso (ler uma questão inteira, com
 * subquestões e origem) vive em `prisma-question-reader.ts`, que só lê.
 */
export interface McpServices {
  readonly libraries: PrismaLibraryRepository;
  readonly publications: PrismaPublicationRepository;
  readonly tree: PrismaDocumentTreeRepository;
  readonly search: PrismaQuestionSearch;
  readonly assessments: PrismaAssessmentStore;
  readonly questions: PrismaQuestionRepository;
  readonly questionReader: PrismaQuestionReader;
  readonly options: PrismaOptionWriter;
  readonly validation: PrismaValidationWriter;
  readonly patches: PrismaPatchApplier;
  /** Compila o candidato antes de gravar. Troca-se nos testes: não há worker de LaTeX lá. */
  readonly latex: LatexChecker;
  /** O estado da questão que o diff de patch compara. */
  readonly readState: (questionId: string) => Promise<QuestionState | null>;
  /** O endereço público do app, para as ferramentas devolverem links que abrem. */
  readonly baseUrl: string;
  /** A imagem do trecho do livro de onde a questão veio. */
  readonly sourceImages: (questionId: string) => Promise<SourceImages>;
}

export function mcpServices(): McpServices {
  return {
    libraries: new PrismaLibraryRepository(),
    publications: new PrismaPublicationRepository(),
    tree: new PrismaDocumentTreeRepository(),
    search: new PrismaQuestionSearch(),
    assessments: new PrismaAssessmentStore(),
    questions: new PrismaQuestionRepository(),
    questionReader: new PrismaQuestionReader(),
    options: new PrismaOptionWriter(),
    validation: new PrismaValidationWriter(),
    patches: new PrismaPatchApplier(),
    latex: new RendererLatexChecker(),
    readState: (questionId) => readQuestionState(questionId),
    baseUrl: appEnv().publicBaseUrl,
    sourceImages: (questionId) => readSourceImages(questionId),
  };
}
