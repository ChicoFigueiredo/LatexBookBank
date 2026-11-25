-- O livro de resoluções aponta para o livro que ele resolve (ADR 0013).
--
-- Só uma coluna nova e um índice, aditivos: `publications` tem as linhas do acervo, e o SQLite
-- acrescenta coluna sem copiar a tabela. A chave estrangeira entra na própria coluna
-- (`REFERENCES ... ON DELETE SET NULL`), que o SQLite aceita em `ADD COLUMN` com default nulo.
ALTER TABLE "publications" ADD COLUMN "resolvesPublicationId" TEXT REFERENCES "publications" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "publications_resolvesPublicationId_idx" ON "publications"("resolvesPublicationId");
