-- Proposta de causa, fila de refazer e Nota de errata (ADR 0027, #299). Aditiva: colunas novas e uma tabela nova.
ALTER TABLE "math_derive_cells" ADD COLUMN "proposedCause" TEXT;
ALTER TABLE "math_derive_cells" ADD COLUMN "proposedReason" TEXT;
ALTER TABLE "math_derive_cells" ADD COLUMN "proposedFixJson" TEXT;
ALTER TABLE "math_derive_cells" ADD COLUMN "proposedBy" TEXT;
ALTER TABLE "math_derive_cells" ADD COLUMN "proposedAt" DATETIME;
ALTER TABLE "math_derive_cells" ADD COLUMN "redoRequestedAt" DATETIME;

-- CreateTable
CREATE TABLE "errata_notes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "questionId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "bookAnswer" TEXT NOT NULL,
    "correctAnswer" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "errata_notes_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "questions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "errata_notes_questionId_chave_key" ON "errata_notes"("questionId", "chave");
