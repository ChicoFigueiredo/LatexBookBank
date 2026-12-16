/**
 * Carrega na publicação de um exame ANPEC (biblioteca ANPEC Provas) a árvore da prova, a partir da transcrição revisada
 * (ADR 0025): um capítulo por prova, a questão-pai com o enunciado comum, cada item (0)–(4) uma subquestão livre com a
 * Resposta do gabarito, a numérica sem filhas, banca/ano/tags/chave e a âncora de cada questão na página do PDF.
 *
 *   cd apps/web && DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-anpec-prova.ts --ano <AAAA> [--transcricao <json>] [--pdf <pdf>] [--publicacao <id>] [--aplicar]
 *
 * Não usa IA e não chama rede. Sem `--aplicar` só roda numa cópia do banco (o nome precisa ter "copia"). No banco real:
 * com o app parado e depois de um backup, o mesmo comando com `--aplicar`. Recusa publicação que já tem nós (não duplica).
 * Os caminhos de /home/chico/lbb-ensaios/anpec/provas/<ano>/ são o padrão; `ANPEC_PROVAS_DIR` muda a raiz.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "@infrastructure/database/sqlite/client";
import { generateKeyBetween } from "@/shared/ordering/fractional-index";
import type { NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import { planQuestion } from "@modules/questions/domain/question-blueprint";
import { tagKey } from "@modules/questions/domain/tag";
import { countProvas, planAnpecProva, type PageBox, type Transcricao } from "@modules/scan/domain/anpec-prova-plan";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const APPLY = argv.includes("--aplicar");
const ANO = Number(option("ano"));
if (!Number.isInteger(ANO)) throw new Error("Informe --ano <AAAA>.");
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const TRANSCRICAO = option("transcricao") ?? path.join(ROOT, String(ANO), "transcricao.json");
const PDF = option("pdf") ?? path.join(ROOT, String(ANO), `Exame ANPEC ${ANO}.pdf`);

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const transcricao = JSON.parse(readFileSync(TRANSCRICAO, "utf8")) as Transcricao & { publicacao?: string };
if (transcricao.ano !== ANO) throw new Error(`A transcrição é de ${transcricao.ano}, não de ${ANO}.`);
const PUBLICATION = option("publicacao") ?? transcricao.publicacao;
if (!PUBLICATION) throw new Error("Informe --publicacao <id> (ou `publicacao` na transcrição).");

/** A região do texto de cada página (sem o número do rodapé), em frações da página, medida no PDF. */
function measurePages(pdf: string): Map<number, PageBox> {
  if (!existsSync(pdf)) return new Map();
  const xml = execFileSync("pdftotext", ["-bbox", pdf, "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const boxes = new Map<number, PageBox>();
  let pageNumber = 0;
  for (const page of xml.split("<page ").slice(1)) {
    pageNumber++;
    const size = /width="([\d.]+)" height="([\d.]+)"/.exec(page);
    if (!size) continue;
    const [w, h] = [Number(size[1]), Number(size[2])];
    let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
    for (const m of page.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">/g)) {
      const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
      if (d > h * 0.93) continue; // o número da página
      x0 = Math.min(x0, a);
      y0 = Math.min(y0, b);
      x1 = Math.max(x1, c);
      y1 = Math.max(y1, d);
    }
    if (!Number.isFinite(x0)) continue;
    const pad = 0.012;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const x = clamp(x0 / w - pad);
    const y = clamp(y0 / h - pad);
    boxes.set(pageNumber, { pageNumber, x, y, width: clamp(x1 / w + pad) - x, height: clamp(y1 / h + pad) - y });
  }
  return boxes;
}

const boxes = measurePages(PDF);
const plan = planAnpecProva(transcricao, { boxes });
log(`plano: ${plan.length} nós (${plan.filter((n) => n.chave !== null).length} questões e subquestões), ${boxes.size} páginas medidas`);

const publication = await prisma.publication.findUnique({
  where: { id: PUBLICATION },
  select: { id: true, workspaceId: true, title: true, sourcePdfAssetId: true },
});
if (!publication) throw new Error(`Publicação ${PUBLICATION} não encontrada neste banco.`);
if (!publication.sourcePdfAssetId) throw new Error("A publicação não tem o PDF de origem (sourcePdfAssetId): as âncoras não teriam onde apontar.");
const existing = await prisma.documentNode.count({ where: { publicationId: publication.id, deletedAt: null } });
if (existing > 0) throw new Error(`A publicação "${publication.title}" já tem ${existing} nós; o script não duplica. Restaure a cópia e rode de novo.`);

const blueprint = planQuestion({ type: "DISCURSIVE" });
const method = "transcricao:anpec-prova@1";
const model = "leitura do texto do PDF e da imagem das páginas, revisada por gente";

const summary = await prisma.$transaction(
  async (tx) => {
    const tagIds = new Map<string, string>();
    const known = await tx.tag.findMany({ where: { workspaceId: publication.workspaceId }, select: { id: true, name: true } });
    const tagId = async (name: string, kind: string): Promise<string> => {
      const key = tagKey(name);
      const cached = tagIds.get(key);
      if (cached) return cached;
      const found = known.find((tag) => tagKey(tag.name) === key);
      const id = found?.id ?? (await tx.tag.create({ data: { workspaceId: publication.workspaceId, name, kind }, select: { id: true } })).id;
      tagIds.set(key, id);
      return id;
    };

    const created = new Map<string, string>();
    const lastKey = new Map<string | null, string | null>();
    let questions = 0;
    let anchors = 0;

    for (const node of plan) {
      const parentId = node.parent === null ? null : (created.get(node.parent) ?? null);
      if (node.parent !== null && parentId === null) throw new Error(`Plano fora de ordem: ${node.parent} antes de ${node.ref}.`);
      const sortKey = generateKeyBetween(lastKey.get(parentId) ?? null, null);
      lastKey.set(parentId, sortKey);

      const links: NodeAnchorLink[] = [];
      for (const [index, box] of node.anchors.entries()) {
        const row = await tx.sourceAnchor.create({
          data: {
            publicationId: publication.id,
            sourceAssetId: publication.sourcePdfAssetId!,
            pageNumber: box.pageNumber,
            xNormalized: box.x,
            yNormalized: box.y,
            widthNormalized: box.width,
            heightNormalized: box.height,
            sourceText: (node.question?.statementLatex ?? node.title ?? "").slice(0, 20_000),
            extractionMethod: method,
            extractionModel: model,
            metadataJson: JSON.stringify({ itemKey: node.chave ?? node.ref, ano: ANO }),
          },
          select: { id: true },
        });
        links.push({ sourceAnchorId: row.id, role: index === 0 ? "PRIMARY" : "CONTINUATION" });
        anchors++;
      }

      const tagIdsOf = await Promise.all(node.tags.map((tag) => tagId(tag.name, tag.kind)));
      const inserted = await insertNode(tx, {
        columns: {
          publicationId: publication.id,
          parentId,
          kind: node.kind,
          title: node.title,
          originalLabel: node.originalLabel,
          ...(node.bodyLatex !== null ? { bodyLatex: node.bodyLatex } : {}),
          sortKey,
        },
        question: node.question
          ? {
              columns: {
                type: blueprint.type,
                difficulty: blueprint.difficulty,
                statementLatex: node.question.statementLatex,
                answerLatex: node.question.answerLatex,
                originalLatex: node.question.statementLatex,
                status: "DRAFT",
                boundToParent: node.question.boundToParent,
                year: node.question.year,
                board: node.question.board,
                nickname: node.question.nickname,
              },
              options: [],
              tagIds: tagIdsOf,
            }
          : null,
        anchors: links,
      });
      created.set(node.ref, inserted.nodeId);
      if (inserted.questionId) questions++;
    }
    return { nodes: created.size, questions, anchors };
  },
  { timeout: 300_000, maxWait: 10_000 },
);

log("carga:", JSON.stringify(summary));
log("contagens:", JSON.stringify(countProvas(transcricao)));
process.exit(0);
