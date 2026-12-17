/**
 * Carrega na publicação do livro de Andrade (Microeconomia: exercícios resolvidos da ANPEC 1991-2003, Calibre 2689) a árvore lida
 * pela visão: capítulo (assunto) → "Prova de AAAA" → questão → itens (0)–(4) como subquestões livres, a Resolução do livro em
 * `solutionLatex` com âncora SOLUTION, a Resposta vazia (ADR 0025) e os gráficos como figura recortada da página.
 *
 *   cd apps/web && DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-andrade-micro.ts [--plano] [--tex <pasta> [--so-tex]] [--aplicar] [--publicacao <id>]
 *
 * `--plano`: só monta e conta (sem banco), grava `plano.json` e `avisos.txt` em `ANDRADE_DIR`. `--tex <pasta>`: depois da carga, escreve um .tex por
 * capítulo (com as figuras) do que ficou no banco, para o shell compilar (`--so-tex`: sem carregar, de uma publicação já carregada). Sem `--aplicar` só roda numa cópia do banco (nome com "copia").
 * Não usa IA nem rede: lê `ANDRADE_DIR` (padrão /home/chico/lbb-ensaios/anpec/andrade): `cache/p-NNN.md` (páginas), `cache/s-NNN.md`
 * (sumário, págs. 7–13), `livro.pdf` e, se houver, `figuras-ajuste.json` (caixa colada na tinta, chave "pág:x0,y0,x1,y1").
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { storage as storageProvider } from "@infrastructure/composition";
import { prisma } from "@infrastructure/database/sqlite/client";
import { generateKeyBetween } from "@/shared/ordering/fractional-index";
import type { NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import { planQuestion } from "@modules/questions/domain/question-blueprint";
import { tagKey } from "@modules/questions/domain/tag";
import { montarLivro, parseSumario, type FiguraLida, type PaginaLida } from "@modules/scan/domain/andrade-micro";
import { BANCA, countAndrade, planAndradeMicro, type PlannedBookNode } from "@modules/scan/domain/andrade-micro-plan";
import { placeFigures } from "@modules/scan/domain/anpec-prova-plan";
import { figureEnvironment } from "@modules/scan/domain/approval-latex";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { QUESTION_PREVIEW_PROFILE } from "@modules/rendering/domain/latex-profile";
import { assetLatexName } from "@modules/assets/domain/asset-latex-name";
import { asStorageKey } from "@/shared/ports/storage-provider";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const APPLY = argv.includes("--aplicar");
const ONLY_PLAN = argv.includes("--plano");
const TEX_DIR = option("tex");
/** `--so-tex`: não carrega nada, só escreve os .tex do que já está na publicação. */
const SO_TEX = argv.includes("--so-tex");
const DIR = process.env["ANDRADE_DIR"] ?? "/home/chico/lbb-ensaios/anpec/andrade";
const PUBLICATION = option("publicacao") ?? "f0d29801-b593-4cb9-8413-6f79076c026d";
const PDF = option("pdf") ?? path.join(DIR, "livro.pdf");
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!ONLY_PLAN && !APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}

// ─── Leitura das páginas e do sumário ───────────────────────────────────────
const cacheDir = path.join(DIR, "cache");
const pages: PaginaLida[] = [];
let sumarioText = "";
for (const file of readdirSync(cacheDir).sort()) {
  const m = /^([ps])-(\d+)\.md$/.exec(file);
  if (!m) continue;
  const text = readFileSync(path.join(cacheDir, file), "utf8");
  if (m[1] === "s") sumarioText += `\n${text}`;
  else pages.push({ pagina: Number(m[2]), md: text });
}
const sumario = parseSumario(sumarioText);
const livro = montarLivro(pages, sumario);

const adjustFile = path.join(DIR, "figuras-ajuste.json");
const adjust: Record<string, [number, number, number, number]> = existsSync(adjustFile) ? JSON.parse(readFileSync(adjustFile, "utf8")) : {};
const tight = (figura: FiguraLida): FiguraLida => {
  const hit = adjust[`${figura.pagina}:${figura.caixa.join(",")}`];
  return hit ? { pagina: figura.pagina, caixa: hit } : figura;
};
const plan = planAndradeMicro({ capitulos: livro.capitulos, tight });
const counts = countAndrade(plan);
log(`sumário: ${sumario.length} entradas; ${pages.length} páginas; plano: ${plan.length} nós`, JSON.stringify(counts));
if (livro.avisos.length > 0) log(`${livro.avisos.length} avisos de montagem`);

if (ONLY_PLAN) {
  writeFileSync(path.join(DIR, "plano.json"), JSON.stringify({ counts, plan }, null, 1));
  writeFileSync(
    path.join(DIR, "avisos.txt"),
    [...livro.avisos, ...livro.capitulos.flatMap((c) => c.questoes.filter((q) => q.avisos.length > 0).map((q) => `${q.chave} (p. ${q.paginas[0]}): ${q.avisos.join(", ")}`))].join("\n"),
  );
  process.exit(0);
}

const publication = await prisma.publication.findUnique({
  where: { id: PUBLICATION },
  select: { id: true, workspaceId: true, title: true, sourcePdfAssetId: true },
});
if (!publication) throw new Error(`Publicação ${PUBLICATION} não encontrada neste banco.`);
if (!publication.sourcePdfAssetId) throw new Error("A publicação não tem o PDF de origem (sourcePdfAssetId).");
const existing = await prisma.documentNode.count({ where: { publicationId: publication.id, deletedAt: null } });
if (existing > 0 && !SO_TEX) throw new Error(`A publicação "${publication.title}" já tem ${existing} nós; o script não duplica. Restaure a cópia.`);

// ─── Recortes (antes da transação, como a varredura grava) ──────────────────
const figureFiles = new Map<string, { assetId: string; latex: string }[]>();
const solutionFigureFiles = new Map<string, { assetId: string; latex: string }[]>();
const loadPlan = SO_TEX ? [] : plan;
const withFigures = loadPlan.filter((node) => node.figures.length + node.solutionFigures.length > 0);
if (withFigures.length > 0) {
  const bytes = new Uint8Array(readFileSync(PDF));
  const pdf = await new PdfjsDocumentReader().open(bytes);
  const cropper = new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) });
  const assets = new PrismaFigureAssets(storageProvider());
  try {
    for (const node of withFigures) {
      for (const [target, list, tag] of [
        [figureFiles, node.figures, "fig"],
        [solutionFigureFiles, node.solutionFigures, "sol"],
      ] as const) {
        const saved: { assetId: string; latex: string }[] = [];
        for (const [at, figure] of list.entries()) {
          const file = await cropper.crop({ pageNumber: figure.pageNumber, box: figure.box, kind: "raster" });
          const label = `${node.question?.nickname ?? node.ref}-${tag}${at + 1}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          const stored = await assets.save({ workspaceId: publication.workspaceId, publicationId: publication.id, file, label, pageNumber: figure.pageNumber });
          saved.push({ assetId: stored.assetId, latex: figureEnvironment(stored.latexName, figure.widthFraction, "") });
        }
        target.set(node.ref, saved);
      }
      log(`figuras ${node.question?.nickname}: ${node.figures.length} + ${node.solutionFigures.length}`);
    }
  } finally {
    await pdf.close();
  }
}

// ─── Árvore ─────────────────────────────────────────────────────────────────
const blueprint = planQuestion({ type: "DISCURSIVE" });
const method = "visao:andrade-micro@1";
const model = "qwen3-vl (IA Hub), página a página, sobre a imagem do PDF";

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
    for (const node of loadPlan) {
      const parentId = node.parent === null ? null : (created.get(node.parent) ?? null);
      if (node.parent !== null && parentId === null) throw new Error(`Plano fora de ordem: ${node.parent} antes de ${node.ref}.`);
      const sortKey = generateKeyBetween(lastKey.get(parentId) ?? null, null);
      lastKey.set(parentId, sortKey);
      const makeAnchor = async (box: { pageNumber?: number; x: number; y: number; width: number; height: number }, page: number, role: string, crop?: string) =>
        tx.sourceAnchor.create({
          data: {
            publicationId: publication.id,
            sourceAssetId: publication.sourcePdfAssetId!,
            pageNumber: page,
            xNormalized: box.x,
            yNormalized: box.y,
            widthNormalized: box.width,
            heightNormalized: box.height,
            sourceText: (node.question?.statementLatex ?? node.title ?? "").slice(0, 20_000),
            extractionMethod: method,
            extractionModel: model,
            metadataJson: JSON.stringify({ itemKey: node.question?.nickname ?? node.ref, role }),
            ...(crop ? { cropAssetId: crop } : {}),
          },
          select: { id: true },
        });
      const links: NodeAnchorLink[] = [];
      for (const [index, box] of node.anchors.entries()) {
        const row = await makeAnchor(box, box.pageNumber, "PRIMARY");
        links.push({ sourceAnchorId: row.id, role: index === 0 ? "PRIMARY" : "CONTINUATION" });
        anchors++;
      }
      for (const box of node.solutionAnchors) {
        const row = await makeAnchor(box, box.pageNumber, "SOLUTION");
        links.push({ sourceAnchorId: row.id, role: "SOLUTION" });
        anchors++;
      }
      const stmtSaved = figureFiles.get(node.ref) ?? [];
      const solSaved = solutionFigureFiles.get(node.ref) ?? [];
      for (const [list, saved] of [
        [node.figures, stmtSaved],
        [node.solutionFigures, solSaved],
      ] as const) {
        for (const [at, figure] of list.entries()) {
          const row = await makeAnchor({ ...figure.box }, figure.pageNumber, "ILLUSTRATION", saved[at]!.assetId);
          links.push({ sourceAnchorId: row.id, role: "ILLUSTRATION" });
          anchors++;
        }
      }
      const statementLatex = node.question ? placeFigures(node.question.statementLatex, stmtSaved.map((f) => f.latex)) : "";
      const solutionLatex = node.question ? placeFigures(node.question.solutionLatex, solSaved.map((f) => f.latex)) : "";
      const tagIdsOf = await Promise.all(node.tags.map((tag) => tagId(tag.name, tag.kind)));
      const inserted = await insertNode(tx, {
        columns: {
          publicationId: publication.id,
          parentId,
          kind: node.kind,
          title: node.title,
          originalLabel: node.originalLabel,
          sortKey,
        },
        question: node.question
          ? {
              columns: {
                type: blueprint.type,
                difficulty: blueprint.difficulty,
                statementLatex,
                solutionLatex,
                answerLatex: "",
                originalLatex: statementLatex,
                status: "DRAFT",
                boundToParent: false,
                year: node.question.year,
                board: BANCA,
                nickname: node.question.nickname,
              },
              options: [],
              tagIds: tagIdsOf,
            }
          : null,
        anchors: links,
      });
      created.set(node.ref, inserted.nodeId);
      if (inserted.questionId) {
        questions++;
        for (const saved of [...stmtSaved, ...solSaved]) {
          await tx.asset.updateMany({ where: { id: saved.assetId, questionId: null }, data: { questionId: inserted.questionId } });
        }
      }
    }
    return { nodes: created.size, questions, anchors };
  },
  { timeout: 600_000, maxWait: 10_000 },
);
log("carga:", JSON.stringify(summary));
log("contagens:", JSON.stringify(counts));

if (TEX_DIR) {
  // O .tex de cada capítulo, lido do banco (o que foi gravado), para o shell compilar.
  mkdirSync(TEX_DIR, { recursive: true });
  const nodes = await prisma.documentNode.findMany({
    where: { publicationId: publication.id, deletedAt: null },
    orderBy: { sortKey: "asc" },
    select: { id: true, parentId: true, kind: true, title: true, originalLabel: true, question: { select: { statementLatex: true, solutionLatex: true, nickname: true } } },
  });
  const crops = await prisma.asset.findMany({ where: { publicationId: publication.id, kind: "CROP", questionId: { not: null } }, select: { storageKey: true, sha256: true, mimeType: true, originalFilename: true } });
  const named = crops.map((asset) => ({ asset, name: assetLatexName({ sha256: asset.sha256, mimeType: asset.mimeType, originalFilename: asset.originalFilename }) }));
  const kids = (id: string | null) => nodes.filter((n) => n.parentId === id);
  let n = 0;
  for (const chapter of kids(null).filter((x) => x.kind === "CHAPTER")) {
    n++;
    const pieces: string[] = [];
    const walk = (parent: string, depth: number) => {
      for (const node of kids(parent)) {
        if (node.kind === "QUESTION_GROUP") {
          pieces.push(`\\subsection*{${node.title}}`);
          walk(node.id, depth + 1);
        } else if (node.question) {
          const label = depth <= 2 ? `Questão ${node.originalLabel}` : `Item ${node.originalLabel}`;
          pieces.push(`\\paragraph{${label}} {\\small\\texttt{${(node.question.nickname ?? "").replace(/_/g, "\\_")}}}\n${node.question.statementLatex}`);
          if (node.question.solutionLatex !== "") pieces.push(`\\par\\noindent\\textbf{Resolução.} ${node.question.solutionLatex}`);
          walk(node.id, depth + 1);
        }
      }
    };
    walk(chapter.id, 1);
    const tex = [`\\documentclass[11pt]{article}`, `\\usepackage[a4paper,margin=2cm]{geometry}`, ...QUESTION_PREVIEW_PROFILE.preamble, `\\begin{document}`, `\\section*{${chapter.title}}`, ...pieces, `\\end{document}`].join("\n");
    for (const [, name] of tex.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      const hit = named.find((e) => e.name === name);
      if (hit) writeFileSync(path.join(TEX_DIR, name!), (await storageProvider().get(asStorageKey(hit.asset.storageKey))).content);
    }
    writeFileSync(path.join(TEX_DIR, `cap${String(n).padStart(2, "0")}.tex`), tex);
  }
  log(`${n} capítulos escritos em ${TEX_DIR}`);
}
process.exit(0);
