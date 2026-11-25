-- A subquestão é nó, filho da questão (ADR 0012).
--
-- Só colunas e tabelas novas, todas aditivas: a hierarquia da subquestão é a do próprio nó
-- (`document_nodes.parentId`), e o acervo existente continua valendo sem mudar uma linha. Colunas
-- acrescentadas com `ADD COLUMN`, e não a tabela recriada: `questions` tem milhares de linhas, e o
-- SQLite acrescenta coluna com default sem copiar nada.

-- A questão-pai: instruções para a avaliação e o sinal de "embaralhável".
ALTER TABLE "questions" ADD COLUMN "instructionsLatex" TEXT;
ALTER TABLE "questions" ADD COLUMN "shuffleSubquestions" BOOLEAN NOT NULL DEFAULT false;
-- A subquestão presa: citada pelas alternativas do pai, entra sempre na avaliação.
ALTER TABLE "questions" ADD COLUMN "boundToParent" BOOLEAN NOT NULL DEFAULT false;

-- A variante pede o embaralhamento das subquestões livres (padrão: não).
ALTER TABLE "assessment_variants" ADD COLUMN "shuffleSubquestions" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "assessment_item_subquestions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "subquestionId" TEXT NOT NULL,
    "included" BOOLEAN NOT NULL DEFAULT true,
    "points" REAL,
    CONSTRAINT "assessment_item_subquestions_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "assessment_items" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "assessment_variant_subquestion_maps" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "variantQuestionId" TEXT NOT NULL,
    "parentQuestionId" TEXT NOT NULL,
    "subquestionId" TEXT NOT NULL,
    "displayedLabel" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "assessment_variant_subquestion_maps_variantQuestionId_fkey" FOREIGN KEY ("variantQuestionId") REFERENCES "assessment_variant_questions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "assessment_item_subquestions_itemId_subquestionId_key" ON "assessment_item_subquestions"("itemId", "subquestionId");

-- CreateIndex
CREATE INDEX "assessment_variant_subquestion_maps_variantQuestionId_parentQuestionId_position_idx" ON "assessment_variant_subquestion_maps"("variantQuestionId", "parentQuestionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_variant_subquestion_maps_variantQuestionId_subquestionId_key" ON "assessment_variant_subquestion_maps"("variantQuestionId", "subquestionId");
