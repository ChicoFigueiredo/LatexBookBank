/**
 * Põe numa prova ANPEC que já está no banco as resoluções copiadas dos livros de questões (ADR 0025), sem trocar a carga:
 * atualiza no lugar a Resolução (junção; o que não é cópia fica), as tags, as âncoras SOLUTION e, só onde o gabarito não traz
 * Resposta, a Resposta do veredito do livro (tag `resposta-do-livro`). Idempotente e rodável de novo por livro: o gerador
 * (`anpec/resolucoes/gera_resolucoes.py --livro <id>`) troca os trechos daquele livro em `provas/<ano>/resolucoes.json`, e
 * este script refaz os trechos copiados de cada questão a partir do arquivo inteiro.
 *
 *   cd apps/web && DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-anpec-resolucoes.ts --ano <AAAA> [--resolucoes <json>] [--transcricao <json>] [--publicacao <id>] [--so-contar] [--aplicar]
 *
 * Sem `--aplicar` só roda numa cópia do banco (o nome precisa ter "copia"). `--so-contar` não grava nada. No banco real: com o
 * app parado e depois de um backup. A Resposta do gabarito nunca é tocada: só o item que está sem Resposta (e a tag
 * `resposta-do-livro`, se foi o livro quem a deu antes) pode mudar.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "@infrastructure/database/sqlite/client";
import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { planNodeAnchors, isAnchorRole, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import { tagKey } from "@modules/questions/domain/tag";
import type { Transcricao } from "@modules/scan/domain/anpec-prova-plan";
import {
  BOOK_ANSWER_TAG,
  COPIED_RESOLUTION_TAG,
  COPIED_REVIEW_TAG,
  groupByChave,
  mergeCopiedSolution,
  orphanKeys,
  planResolution,
  type Resolucoes,
} from "@modules/scan/domain/anpec-resolucoes";
import { createSolutionAnchors, removeCopiedSolutionAnchors, reuseBookFigures } from "@modules/scan/infrastructure/prisma-anpec-resolucoes";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const APPLY = argv.includes("--aplicar");
const COUNT_ONLY = argv.includes("--so-contar");
const ANO = Number(option("ano"));
if (!Number.isInteger(ANO)) throw new Error("Informe --ano <AAAA>.");
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const TRANSCRICAO = option("transcricao") ?? path.join(ROOT, String(ANO), "transcricao.json");
const RESOLUCOES = option("resolucoes") ?? path.join(ROOT, String(ANO), "resolucoes.json");
const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !COUNT_ONLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const transcricao = JSON.parse(readFileSync(TRANSCRICAO, "utf8")) as Transcricao & { publicacao?: string };
if (transcricao.ano !== ANO) throw new Error(`A transcrição é de ${transcricao.ano}, não de ${ANO}.`);
const PUBLICATION = option("publicacao") ?? transcricao.publicacao;
if (!PUBLICATION) throw new Error("Informe --publicacao <id> (ou `publicacao` na transcrição).");
if (!existsSync(RESOLUCOES)) throw new Error(`Não há ${RESOLUCOES}: rode o gerador antes.`);
const resolucoes = JSON.parse(readFileSync(RESOLUCOES, "utf8")) as Resolucoes;
const byChave = groupByChave(resolucoes);

/** O que a transcrição diz de cada chave: só item de questão V/F pode receber a Resposta do livro. */
const kinds = new Map<string, { isItem: boolean; acceptsBookAnswer: boolean }>();
for (const capitulo of transcricao.capitulos) {
  for (const questao of capitulo.questoes) {
    kinds.set(questao.chave, { isItem: false, acceptsBookAnswer: false });
    for (const item of questao.itens) kinds.set(`${questao.chave}:${item.indice}`, { isItem: true, acceptsBookAnswer: questao.tipo === "vf" });
  }
}
const orphans = orphanKeys(resolucoes, new Set(kinds.keys()));
log(`${resolucoes.entradas.length} trechos para ${byChave.size} chaves; ${orphans.length} chave(s) sem questão na transcrição${orphans.length ? ` (${orphans.slice(0, 5).join(", ")}…)` : ""}`);

const publication = await prisma.publication.findUnique({ where: { id: PUBLICATION }, select: { id: true, workspaceId: true, title: true } });
if (!publication) throw new Error(`Publicação ${PUBLICATION} não encontrada neste banco.`);

const nodes = await prisma.documentNode.findMany({
  where: { publicationId: publication.id, deletedAt: null, question: { nickname: { startsWith: `ANPEC:${ANO}:` } } },
  select: {
    id: true,
    questionId: true,
    question: { select: { id: true, nickname: true, answerLatex: true, solutionLatex: true, tags: { select: { tag: { select: { name: true } } } } } },
  },
});
log(`${nodes.length} questões ANPEC ${ANO} na publicação "${publication.title}"`);

const stats = { comResolucao: 0, itens: 0, pais: 0, respostasDoLivro: 0, revisar: 0, semMudanca: 0, figurasFaltando: [] as string[] };
const reviews: string[] = [];
const rejected: string[] = [];

type Prepared = { node: (typeof nodes)[number]; chave: string; plan: ReturnType<typeof planResolution>; hadBookAnswer: boolean };
const prepared: Prepared[] = [];
for (const node of nodes) {
  const question = node.question!;
  const chave = question.nickname!;
  const kind = kinds.get(chave);
  if (!kind) continue;
  const names = question.tags.map((link) => link.tag.name);
  const hadBookAnswer = names.includes(BOOK_ANSWER_TAG);
  // A Resposta que o livro deu antes conta como vazia: o plano a recalcula com os trechos de agora.
  const answer = hadBookAnswer ? "" : question.answerLatex;
  prepared.push({ node, chave, plan: planResolution(byChave.get(chave) ?? [], { ...kind, answer }), hadBookAnswer });
}
for (const { chave, plan } of prepared) {
  for (const r of plan.rejected) rejected.push(`${chave}: livro ${r.livro} (${r.origem}): ${r.motivo}`);
  if (plan.blocks.length === 0) continue;
  stats.comResolucao++;
  if (chave.split(":").length === 5) stats.itens++;
  else stats.pais++;
  if (plan.bookAnswer !== null) stats.respostasDoLivro++;
  if (plan.reviewReasons.length > 0) {
    stats.revisar++;
    reviews.push(`${chave}: ${plan.reviewReasons.join("; ")}`);
  }
}
log("plano:", JSON.stringify({ ...stats, figurasFaltando: undefined, trechosRejeitados: rejected.length }));
if (rejected.length > 0) console.log(`Trechos NÃO copiados (LaTeX que não compilaria) (${rejected.length}):\n${rejected.join("\n")}`);
if (COUNT_ONLY) process.exit(0);

await prisma.$transaction(
  async (tx) => {
    const known = await tx.tag.findMany({ where: { workspaceId: publication.workspaceId }, select: { id: true, name: true } });
    const tagId = async (name: string): Promise<string> => {
      const found = known.find((tag) => tagKey(tag.name) === tagKey(name));
      if (found) return found.id;
      const created = await tx.tag.create({ data: { workspaceId: publication.workspaceId, name, kind: "CUSTOM" }, select: { id: true, name: true } });
      known.push(created);
      return created.id;
    };
    for (const { node, chave, plan, hadBookAnswer } of prepared) {
      const question = node.question!;
      const hadCopied = question.solutionLatex.includes("% [resolucao-copiada:") || question.tags.some((link) => link.tag.name === COPIED_RESOLUTION_TAG);
      if (plan.blocks.length === 0 && !hadCopied && plan.reviewReasons.length === 0) continue;
      // Só trechos rejeitados (LaTeX que não compilaria) e a tag de revisão já posta: nada a refazer.
      if (plan.blocks.length === 0 && !hadCopied && question.tags.some((link) => link.tag.name === COPIED_REVIEW_TAG)) continue;
      const solution = mergeCopiedSolution(question.solutionLatex, plan.blocks);
      const answer = plan.bookAnswer ?? (hadBookAnswer ? "" : question.answerLatex);
      // Nada mudou desde a última rodada (texto, Resposta e tag): nem a revisão nem as âncoras se repetem.
      if (solution === question.solutionLatex && answer === question.answerLatex && plan.blocks.length > 0 && question.tags.some((link) => link.tag.name === COPIED_RESOLUTION_TAG)) {
        stats.semMudanca++;
        continue;
      }
      await appendQuestionRevision(tx, {
        questionId: question.id,
        origin: "SYSTEM",
        summary: `Resolução copiada dos livros ANPEC (ADR 0025): ${plan.blocks.length} trecho(s)${plan.bookAnswer ? `; Resposta ${plan.bookAnswer} do livro` : ""}${plan.reviewReasons.length ? `. A revisar: ${plan.reviewReasons.join("; ")}` : ""}`.slice(0, 500),
      });
      await tx.question.update({ where: { id: question.id }, data: { solutionLatex: solution, answerLatex: answer } });

      // as tags: entram as do plano; saem as da cópia anterior que o plano de agora não repete
      const wanted = new Set(plan.tags);
      for (const name of plan.tags) {
        await tx.questionTag.upsert({
          where: { questionId_tagId: { questionId: question.id, tagId: await tagId(name) } },
          create: { questionId: question.id, tagId: await tagId(name) },
          update: {},
        });
      }
      for (const name of [COPIED_RESOLUTION_TAG, BOOK_ANSWER_TAG]) {
        if (!wanted.has(name) && question.tags.some((link) => link.tag.name === name)) {
          await tx.questionTag.deleteMany({ where: { questionId: question.id, tagId: await tagId(name) } });
        }
      }
      if (plan.reviewReasons.length === 0 && question.tags.some((link) => link.tag.name === COPIED_REVIEW_TAG) && plan.blocks.length === 0) {
        await tx.questionTag.deleteMany({ where: { questionId: question.id, tagId: await tagId(COPIED_REVIEW_TAG) } });
      }

      // as âncoras SOLUTION: as da cópia anterior saem e as de agora entram, depois das que o nó já tinha
      await removeCopiedSolutionAnchors(tx, node.id);
      const added = await createSolutionAnchors(tx, plan, chave);
      const existing = await tx.documentNodeAnchor.findMany({ where: { documentNodeId: node.id }, orderBy: { sortOrder: "asc" }, select: { sourceAnchorId: true, role: true } });
      const links: NodeAnchorLink[] = existing
        .filter((link) => isAnchorRole(link.role))
        .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
      await writeNodeAnchors(tx, node.id, planNodeAnchors([...links, ...added]));

      stats.figurasFaltando.push(...(await reuseBookFigures(tx, { workspaceId: publication.workspaceId, publicationId: publication.id, questionId: question.id, figures: plan.figures })));
    }
  },
  { timeout: 300_000, maxWait: 10_000 },
);
log("gravado:", JSON.stringify({ ...stats, figurasFaltando: stats.figurasFaltando.length }));
if (reviews.length > 0) console.log(`A revisar (${reviews.length}):\n${reviews.join("\n")}`);
process.exit(0);
