/**
 * Carrega na publicação de um exame ANPEC (biblioteca ANPEC Provas) a árvore da prova, a partir da transcrição revisada
 * (ADR 0025): um capítulo por prova, a questão-pai com o enunciado comum, cada item (0)–(4) uma subquestão livre com a
 * Resposta do gabarito, a numérica sem filhas, banca/ano/tags/chave e a âncora de cada questão na página do PDF.
 *
 *   cd apps/web && DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-anpec-prova.ts --ano <AAAA> [--transcricao <json>] [--pdf <pdf>] [--publicacao <id>] [--substituir] [--aplicar]
 *
 * Figuras (gráficos, curvas): a questão que tem `figuras` na transcrição ganha o recorte do PDF do ano, gravado no acervo
 * como a varredura grava (Asset CROP, PDF/PNG de tela, âncora ILLUSTRATION com `cropAssetId`), e o enunciado cita o arquivo
 * no `figure` do app, no lugar de `[[figura:K]]` (ou no fim). Os recortes saem antes da transação, como na varredura.
 *
 * Resoluções dos livros (ADR 0025): se existir `provas/<ano>/resolucoes.json` (gerado por `anpec/resolucoes/gera_resolucoes.py`),
 * a carga já grava a Resolução copiada de cada item (texto como está, crédito do livro e âncora SOLUTION para a página do
 * PDF dele), as tags `resolucao-do-livro`/`resolucao-revisar` e, só onde o gabarito não traz Resposta, a Resposta do veredito
 * do livro com a tag `resposta-do-livro`. `--sem-resolucoes` carrega só a prova; `--resolucoes <json>` troca o arquivo. Assim um
 * `--substituir` não perde as resoluções. Para ano que já está no banco sem trocar a carga: `apply-anpec-resolucoes.ts`.
 *
 * Não usa IA e não chama rede. Sem `--aplicar` só roda numa cópia do banco (o nome precisa ter "copia"). No banco real:
 * com o app parado e depois de um backup, o mesmo comando com `--aplicar`. Recusa publicação que já tem nós (não duplica);
 * com `--substituir`, tira da vista (deletedAt, na lixeira do app) a carga ANPEC já feita daquele ano, na mesma transação que grava a nova —
 * serve para corrigir um ano que já está no banco. Só toca na publicação pedida e recusa se houver questão que não seja `ANPEC:<ano>:`.
 * Os caminhos de /home/chico/lbb-ensaios/anpec/provas/<ano>/ são o padrão; `ANPEC_PROVAS_DIR` muda a raiz.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "@infrastructure/database/sqlite/client";
import { storage as storageProvider } from "@infrastructure/composition";
import { generateKeyBetween } from "@/shared/ordering/fractional-index";
import type { NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { softDeleteAnpecProva } from "@modules/scan/infrastructure/prisma-anpec-prova-replace";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import { planQuestion } from "@modules/questions/domain/question-blueprint";
import { tagKey } from "@modules/questions/domain/tag";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { countProvas, placeFigures, planAnpecProva, type PageBox, type Transcricao } from "@modules/scan/domain/anpec-prova-plan";
import { orphanKeys, type Resolucoes } from "@modules/scan/domain/anpec-resolucoes";
import { createSolutionAnchors, reuseBookFigures } from "@modules/scan/infrastructure/prisma-anpec-resolucoes";
import { figureEnvironment } from "@modules/scan/domain/approval-latex";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const APPLY = argv.includes("--aplicar");
const REPLACE = argv.includes("--substituir");
const ANO = Number(option("ano"));
if (!Number.isInteger(ANO)) throw new Error("Informe --ano <AAAA>.");
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const TRANSCRICAO = option("transcricao") ?? path.join(ROOT, String(ANO), "transcricao.json");
const RESOLUCOES = option("resolucoes") ?? path.join(ROOT, String(ANO), "resolucoes.json");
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
function measurePages(pdf: string): { boxes: Map<number, PageBox>; sizes: Map<number, { width: number; height: number }> } {
  const sizes = new Map<number, { width: number; height: number }>();
  if (!existsSync(pdf)) return { boxes: new Map(), sizes };
  const xml = execFileSync("pdftotext", ["-bbox", pdf, "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const boxes = new Map<number, PageBox>();
  let pageNumber = 0;
  for (const page of xml.split("<page ").slice(1)) {
    pageNumber++;
    const size = /width="([\d.]+)" height="([\d.]+)"/.exec(page);
    if (!size) continue;
    const [w, h] = [Number(size[1]), Number(size[2])];
    sizes.set(pageNumber, { width: w, height: h });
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
  return { boxes, sizes };
}

const resolucoes: Resolucoes | null = !argv.includes("--sem-resolucoes") && existsSync(RESOLUCOES) ? (JSON.parse(readFileSync(RESOLUCOES, "utf8")) as Resolucoes) : null;
const { boxes, sizes } = measurePages(PDF);
const plan = planAnpecProva(transcricao, { boxes, pageSizes: sizes, resolucoes });
if (resolucoes) {
  const orphans = orphanKeys(resolucoes, new Set(plan.map((node) => node.chave).filter((chave): chave is string => chave !== null)));
  log(`resoluções: ${resolucoes.entradas.length} trechos de ${new Set(resolucoes.entradas.map((e) => e.livro)).size} livro(s); ${orphans.length} chave(s) sem questão na transcrição${orphans.length ? ` (${orphans.slice(0, 5).join(", ")}…)` : ""}`);
}
log(`plano: ${plan.length} nós (${plan.filter((n) => n.chave !== null).length} questões e subquestões), ${boxes.size} páginas medidas`);

const publication = await prisma.publication.findUnique({
  where: { id: PUBLICATION },
  select: { id: true, workspaceId: true, title: true, sourcePdfAssetId: true },
});
if (!publication) throw new Error(`Publicação ${PUBLICATION} não encontrada neste banco.`);
if (!publication.sourcePdfAssetId) throw new Error("A publicação não tem o PDF de origem (sourcePdfAssetId): as âncoras não teriam onde apontar.");
const existing = await prisma.documentNode.count({ where: { publicationId: publication.id, deletedAt: null } });
if (existing > 0 && !REPLACE) throw new Error(`A publicação "${publication.title}" já tem ${existing} nós; o script não duplica. Use --substituir para trocar a carga deste ano, ou restaure a cópia.`);

/** Os recortes das figuras, gravados antes da transação (arquivo dentro de transação deixa órfão se ela falha). */
const figureFiles = new Map<string, { assetId: string; latex: string }[]>();
const withFigures = plan.filter((node) => node.figures.length > 0);
if (withFigures.length > 0) {
  if (!existsSync(PDF)) throw new Error(`Há figuras na transcrição, mas o PDF do ano não está em ${PDF}.`);
  const bytes = new Uint8Array(readFileSync(PDF));
  const pdf = await new PdfjsDocumentReader().open(bytes);
  const cropper = new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) });
  const assets = new PrismaFigureAssets(storageProvider());
  try {
    for (const node of withFigures) {
      const saved: { assetId: string; latex: string }[] = [];
      for (const [at, figure] of node.figures.entries()) {
        const file = await cropper.crop({ pageNumber: figure.pageNumber, box: figure.box, kind: figure.kind === "vector" ? "vector" : "raster" });
        const label = `${node.chave ?? node.ref}-fig${at + 1}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const stored = await assets.save({
          workspaceId: publication.workspaceId,
          publicationId: publication.id,
          file,
          label,
          pageNumber: figure.pageNumber,
        });
        const caption = figure.caption === null ? "" : `  \\caption{${escapeLatexText(figure.caption)}}`;
        saved.push({ assetId: stored.assetId, latex: figureEnvironment(stored.latexName, figure.widthFraction, caption) });
        log(`figura ${node.chave} #${at + 1}: p. ${figure.pageNumber}, ${file.mimeType}${file.fallbackReason ? ` (${file.fallbackReason})` : ""}`);
      }
      figureFiles.set(node.ref, saved);
    }
  } finally {
    await pdf.close();
  }
}

const blueprint = planQuestion({ type: "DISCURSIVE" });
const method = "transcricao:anpec-prova@1";
const model = "leitura do texto do PDF e da imagem das páginas, revisada por gente";

const summary = await prisma.$transaction(
  async (tx) => {
    if (REPLACE) {
      const removed = await softDeleteAnpecProva(tx, publication.id, ANO);
      log(`substituir: ${removed.nodes} nós da carga anterior foram para a lixeira`);
    }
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
    let resolutions = 0;
    const missingFigures: string[] = [];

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

      // A figura da questão: o enunciado cita o recorte, e a âncora ILLUSTRATION guarda qual arquivo é.
      const figureSaved = figureFiles.get(node.ref) ?? [];
      for (const [at, figure] of node.figures.entries()) {
        const saved = figureSaved[at]!;
        const row = await tx.sourceAnchor.create({
          data: {
            publicationId: publication.id,
            sourceAssetId: publication.sourcePdfAssetId!,
            pageNumber: figure.pageNumber,
            xNormalized: figure.box.x,
            yNormalized: figure.box.y,
            widthNormalized: figure.box.width,
            heightNormalized: figure.box.height,
            sourceText: (figure.caption ?? "figura do enunciado").slice(0, 20_000),
            extractionMethod: method,
            extractionModel: model,
            metadataJson: JSON.stringify({ itemKey: node.chave ?? node.ref, ano: ANO, role: "ILLUSTRATION" }),
            cropAssetId: saved.assetId,
          },
          select: { id: true },
        });
        links.push({ sourceAnchorId: row.id, role: "ILLUSTRATION" });
        anchors++;
      }
      // A resolução copiada do livro: a âncora SOLUTION é do PDF dele (a página de onde o texto veio).
      if (node.chave !== null && node.resolution.anchors.length > 0) {
        const solutionLinks = await createSolutionAnchors(tx, node.resolution, node.chave);
        links.push(...solutionLinks);
        anchors += solutionLinks.length;
      }
      const statementLatex = node.question ? placeFigures(node.question.statementLatex, figureSaved.map((f) => f.latex)) : "";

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
                statementLatex,
                answerLatex: node.question.answerLatex,
                solutionLatex: node.question.solutionLatex,
                originalLatex: statementLatex,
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
      if (inserted.questionId && node.resolution.blocks.length > 0) {
        resolutions++;
        missingFigures.push(...(await reuseBookFigures(tx, { workspaceId: publication.workspaceId, publicationId: publication.id, questionId: inserted.questionId, figures: node.resolution.figures })));
      }
      // O recorte passa a ser da questão: é por `questionId` que o render dela acha o arquivo.
      if (inserted.questionId) {
        for (const saved of figureSaved) {
          await tx.asset.updateMany({ where: { id: saved.assetId, questionId: null }, data: { questionId: inserted.questionId } });
        }
      }
    }
    return { nodes: created.size, questions, anchors, resolutions, missingFigures };
  },
  { timeout: 300_000, maxWait: 10_000 },
);

log("carga:", JSON.stringify(summary));
log("contagens:", JSON.stringify(countProvas(transcricao)));
process.exit(0);
