-- CreateTable
CREATE TABLE "math_derive_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publicationId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemJson" TEXT NOT NULL,
    "itemHash" TEXT NOT NULL,
    "aiModel" TEXT NOT NULL,
    "instructionsDigest" TEXT NOT NULL,
    "engineVersion" TEXT,
    "conferredAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "math_derive_items_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publications" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "math_derive_cells" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "chave" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "cellJson" TEXT NOT NULL,
    "engineUnicode" TEXT,
    "engineLatex" TEXT,
    "expectedJson" TEXT,
    "verdict" TEXT,
    "unicodeOutput" TEXT,
    "latexOutput" TEXT,
    "unicodeSeal" TEXT,
    "latexSeal" TEXT,
    "parity" BOOLEAN,
    "notesJson" TEXT,
    "suspicion" TEXT,
    "comparisonNote" TEXT,
    "level" TEXT,
    "confirmedBy" TEXT,
    "confirmedAt" DATETIME,
    "cause" TEXT,
    "causeNote" TEXT,
    "causeBy" TEXT,
    "causeAt" DATETIME,
    "suggestedCause" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "math_derive_cells_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "math_derive_items" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
-- A Convenção numérica do livro (ADR 0018). `ADD COLUMN` em vez do redefine que o Prisma gera: a
-- tabela dos livros não é recriada, e nada que aponta para ela pode ser tocado pelo caminho.
ALTER TABLE "publications" ADD COLUMN "decimalSeparator" TEXT NOT NULL DEFAULT ',';
ALTER TABLE "publications" ADD COLUMN "thousandsSeparator" TEXT NOT NULL DEFAULT '.';

-- CreateIndex
CREATE UNIQUE INDEX "math_derive_items_nodeId_key" ON "math_derive_items"("nodeId");

-- CreateIndex
CREATE INDEX "math_derive_items_publicationId_itemKey_idx" ON "math_derive_items"("publicationId", "itemKey");

-- CreateIndex
CREATE INDEX "math_derive_cells_verdict_idx" ON "math_derive_cells"("verdict");

-- CreateIndex
CREATE UNIQUE INDEX "math_derive_cells_itemId_position_key" ON "math_derive_cells"("itemId", "position");

