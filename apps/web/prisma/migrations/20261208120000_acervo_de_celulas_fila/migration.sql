-- CreateTable
-- A fila de saída das células para o Acervo de Células do Math Derive (aditiva: só uma tabela nova).
CREATE TABLE "math_derive_acervo_envios" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publicationId" TEXT NOT NULL,
    "cellId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "chapter" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "errorKind" TEXT,
    "lastError" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "payloadHash" TEXT NOT NULL,
    "sentHash" TEXT,
    "sentAt" DATETIME,
    "notebookId" TEXT,
    "versao" INTEGER,
    "versaoNova" BOOLEAN,
    "execucao" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "math_derive_acervo_envios_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publications" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "math_derive_acervo_envios_state_publicationId_idx" ON "math_derive_acervo_envios"("state", "publicationId");

-- CreateIndex
CREATE UNIQUE INDEX "math_derive_acervo_envios_publicationId_cellId_key" ON "math_derive_acervo_envios"("publicationId", "cellId");
