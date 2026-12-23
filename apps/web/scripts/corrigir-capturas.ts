/**
 * Correções de captura em lote (ADR 0027): troca um trecho exato do texto da questão pelo que está na
 * página do livro. O estado anterior vai para o Histórico e a gravação passa pelo mesmo caminho do editor.
 *
 *   bun --conditions=react-server run scripts/corrigir-capturas.ts <arquivo.json> [--aplicar]
 *
 *   O arquivo é uma lista de `{ node, campo, de, para, motivo }`: `node` é o id do nó da questão na árvore,
 *   `campo` é statementLatex, answerLatex, solutionLatex ou complementLatex (nó de questão) ou bodyLatex
 *   (nó de teoria: capítulo, seção, exemplo), e `de` tem de aparecer uma única vez; `de` vazio só preenche um campo que está vazio. Se `de` sumiu e `para` já está lá, a correção já foi feita e nada muda.
 *
 *   Grava numa cópia do banco (nome com "copia"); no banco real, só com --aplicar, backup antes e app
 *   parado. Uma correção que não casa não impede as outras, mas o processo sai com erro.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { z } from "zod";

import { appendQuestionRevision } from "../src/infrastructure/agent/prisma-question-state.ts";
import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { guardDatabase } from "../src/modules/math-derive/application/database-guard.ts";
import { canHaveBody } from "../src/modules/document-tree/domain/node-body.ts";
import { isNodeKind } from "../src/modules/document-tree/domain/node-kind.ts";
import { appendNodeRevision } from "../src/modules/document-tree/infrastructure/prisma-node-body.ts";
import { saveQuestion } from "../src/modules/questions/application/save-question.ts";
import { PrismaQuestionRepository } from "../src/modules/questions/infrastructure/prisma-question-repository.ts";
import { PrismaValidationWriter } from "../src/modules/questions/infrastructure/prisma-validation-writer.ts";

const Corrections = z.array(
  z.object({
    node: z.string().min(1),
    campo: z.enum([
      "statementLatex",
      "answerLatex",
      "solutionLatex",
      "complementLatex",
      "bodyLatex",
    ]),
    de: z.string(),
    para: z.string(),
    motivo: z.string().min(1),
  }),
);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { aplicar: { type: "boolean" } },
});
const [file] = positionals;
if (!file) throw new Error("uso: corrigir-capturas.ts <arquivo.json> [--aplicar]");
const guard = guardDatabase(process.env["DATABASE_URL"] ?? "", values.aplicar === true);
if (!guard.allowed) console.log(`ENSAIO, nada gravado: ${guard.reason}`);

const questions = new PrismaQuestionRepository();
const validation = new PrismaValidationWriter();
let failed = 0;

for (const fix of Corrections.parse(JSON.parse(readFileSync(file, "utf8")))) {
  const refuse = (why: string): void => {
    failed += 1;
    console.log(`NÃO       ${fix.node} ${fix.campo}: ${why}`);
  };
  const node = await prisma.documentNode.findUnique({
    where: { id: fix.node },
    select: {
      questionId: true,
      deletedAt: true,
      kind: true,
      title: true,
      bodyLatex: true,
      updatedAt: true,
    },
  });
  if (!node || node.deletedAt !== null) {
    refuse("o nó não existe");
    continue;
  }
  const theory = fix.campo === "bodyLatex";
  if (theory && !(isNodeKind(node.kind) && canHaveBody(node.kind))) {
    refuse("este nó não tem corpo de teoria");
    continue;
  }
  const current =
    theory || node.questionId === null ? null : await questions.findById(node.questionId);
  if (!theory && current === null) {
    refuse("o nó não é de questão");
    continue;
  }
  const text = (fix.campo === "bodyLatex" ? node.bodyLatex : current?.[fix.campo]) ?? "";
  const fills = fix.de === "" && fix.para !== "" && text.trim() === "";
  const times = fix.de === "" ? Number(fills) : text.split(fix.de).length - 1;
  // Quando `para` só estende `de`, o `de` continua no texto depois da correção: sem esta conta, rodar de novo
  // repetiria o acréscimo.
  const extendsText = fix.de !== "" && fix.para.includes(fix.de);
  if ((times === 0 || extendsText) && fix.para !== "" && text.includes(fix.para)) {
    console.log(`já feita  ${fix.node} ${fix.campo}`);
    continue;
  }
  if (times !== 1) {
    refuse(
      fix.de === "" ? "`de` vazio, mas o campo já tem texto" : `o trecho aparece ${times} vezes`,
    );
    continue;
  }
  const corrected = fills ? fix.para : text.replace(fix.de, () => fix.para);
  const summary = `Correção de captura pela Revisão de fórmulas: ${fix.motivo}`;
  if (guard.allowed && theory) {
    // A revisão sai como AGENT, e não USER como no editor: o corpo corrigido por ajudante continua *a revisar*.
    await prisma.$transaction(async (tx) => {
      const written = await tx.documentNode.updateMany({
        where: { id: fix.node, updatedAt: node.updatedAt },
        data: { bodyLatex: corrected },
      });
      if (written.count !== 1) throw new Error(`${fix.node} mudou durante a correção`);
      await appendNodeRevision(tx, {
        nodeId: fix.node,
        origin: "AGENT",
        summary,
        snapshot: { title: node.title, bodyLatex: node.bodyLatex },
      });
    });
  }
  if (guard.allowed && current !== null) {
    await prisma.$transaction((tx) =>
      appendQuestionRevision(tx, {
        questionId: current.id,
        origin: "AGENT",
        summary,
      }),
    );
    await saveQuestion(
      questions,
      {
        questionId: current.id,
        expectedUpdatedAt: current.updatedAt,
        edit: { [fix.campo]: corrected },
      },
      validation,
    );
  }
  console.log(
    `${guard.allowed ? "corrigida" : "corrigiria"} ${fix.node} ${fix.campo}: ${fix.motivo}`,
  );
}

await prisma.$disconnect();
process.exit(failed === 0 ? 0 : 1);
