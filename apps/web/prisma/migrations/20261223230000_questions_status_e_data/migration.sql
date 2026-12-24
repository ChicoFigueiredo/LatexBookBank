-- A página inicial varria a tabela inteira de questões quatro vezes por abertura (4,3 GB lidos, 10 a 14 s).
-- CreateIndex
CREATE INDEX "questions_validationStatus_idx" ON "questions"("validationStatus");

-- CreateIndex
CREATE INDEX "questions_updatedAt_idx" ON "questions"("updatedAt");
