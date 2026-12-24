-- A fila de captura por livro (Home) lia as 573 mil âncoras inteiras, 2,5 GB, só para contar.
-- CreateIndex
CREATE INDEX "source_anchors_publicationId_id_idx" ON "source_anchors"("publicationId", "id");
