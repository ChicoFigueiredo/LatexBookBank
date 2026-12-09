/**
 * As figuras das resoluções da *Resolução do Halliday e Resnick* (`book-halliday-resolucao-v1`), um volume por vez.
 *
 * A Resolução já está aprovada (`apply-fis-halliday-resolucao.ts`): o texto de cada resolução foi escrito na Resolução das
 * questões do livro-texto, sob a marca `% [livro-de-resolucoes]`. As figuras (circuitos, diagramas, gráficos) não foram:
 * reaplicar a Resolução não as traz — a aprovação pula a questão que já tem a marca —, e emitir um item `FIGURE` no perfil
 * mascararia o recorte da visão e jogaria fora o cache dela. Este script é o caminho só de figuras (o mesmo do
 * `apply-larson-solucionario-figuras.ts`): **não varre, não chama a IA, não mexe nos itens**.
 *
 *   1. lê as páginas do PDF da Resolução e monta as resoluções (`buildItems`), como a varredura;
 *   2. acha os gráficos (`hallidayFigures`) e a resolução e a parte ("(a)", "(b)") de cada um, pela posição na página;
 *   3. liga a resolução à questão pelo item aprovado da varredura (`ScanItem.documentNodeId`);
 *   4. recorta cada figura do PDF (vetor, ou PNG) e grava os assets no storage;
 *   5. acrescenta o ambiente `figure` ao fim do trecho do livro na Resolução da subquestão da letra (ou da questão), com a
 *      âncora `ILLUSTRATION` do recorte.
 *
 * **Idempotente**: cada figura deixa a marca `% [figura-do-livro:p19:388:108]` na Resolução; quem já a tem é pulado antes de
 * recortar qualquer coisa. Sem `--aplicar` é o ensaio: só conta e mostra exemplos (não escreve no banco nem no storage).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> \
 *   bun --conditions=react-server run scripts/apply-fis-halliday-resolucao-figuras.ts \
 *     (--res <pubId da Resolução> | --vol 1..4 [--importados <arquivo>]) [--paginas A-B] [--aplicar [--real]] [--exemplos 8] [--saida <json>]
 *
 * `--aplicar` num banco sem "copia" no nome exige `--real` (e, antes, o app parado e um backup do banco).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { prisma } from "@infrastructure/database/sqlite/client";
import { storage as storageProvider } from "@infrastructure/composition";
import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import { buildLinesWith, type PageModel } from "@modules/scan/domain/page";
import { bookHallidayResolucaoV1 } from "@modules/scan/domain/profiles/book-halliday-resolucao-v1";
import { hallidayFigures, type HallidayFigure } from "@modules/scan/domain/profiles/halliday-resolucao-figures";
import { chooseTarget, figureBlock, letterOfLabel, writeFigure } from "@modules/scan/domain/resolution-figure-write";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { asStorageKey } from "@shared/ports";

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

/** A publicação da Resolução: `--res`, ou o volume (`--vol`) pelo `importados.txt` (Calibre 14, 17, 16 e 15). */
function resolutionPublication(): string {
  const direct = option("res");
  if (direct) return direct;
  const vol = Number(option("vol"));
  const calibre = ({ 1: 14, 2: 17, 3: 16, 4: 15 } as Record<number, number>)[vol];
  const file = option("importados") ?? "/home/chico/lbb-ensaios/fisica/importados.txt";
  if (calibre === undefined || !existsSync(file)) {
    throw new Error("uso: (--res <id da publicação da Resolução> | --vol 1..4) [--paginas A-B] [--aplicar [--real]] [--exemplos N] [--saida <json>]");
  }
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [id, pub] = line.trim().split(/\s+/);
    if (id === String(calibre) && pub) return pub;
  }
  throw new Error(`o ${file} não tem o Calibre ${calibre}`);
}
const SOL = resolutionPublication();
const APPLY = flag("aplicar");
const RANGE = option("paginas");
const SAMPLES = Number(option("exemplos") ?? 6);
const OUT = option("saida");
const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (APPLY && !DATABASE_URL.includes("copia") && !flag("real")) {
  throw new Error('--aplicar num banco sem "copia" no nome exige --real (com o app parado e um backup do banco).');
}

// Sob o Bun, cada `$transaction` do Prisma com libSQL deixa um descritor aberto até o coletor de lixo passar.
const bunRuntime = (globalThis as unknown as { Bun?: { gc(sync: boolean): void } }).Bun;
if (bunRuntime) setInterval(() => bunRuntime.gc(true), 15_000).unref();

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

// ─── As páginas e as figuras ────────────────────────────────────────────────

const sourceAsset = await prisma.asset.findFirstOrThrow({
  where: { publicationId: SOL, kind: "SOURCE_PDF" },
  select: { id: true, storageKey: true },
});
const publication = await prisma.publication.findUniqueOrThrow({ where: { id: SOL }, select: { workspaceId: true } });
const storage = storageProvider();
const bytes = (await storage.get(asStorageKey(sourceAsset.storageKey))).content;
const pdf = await new PdfjsDocumentReader().open(bytes);

const [from, to] = RANGE ? RANGE.split("-").map(Number) : [1, pdf.pageCount];
const last = Math.min(to ?? pdf.pageCount, pdf.pageCount);
log(`lendo as páginas ${from} a ${last} de ${pdf.pageCount}…`);
const decode = buildLinesWith(bookHallidayResolucaoV1.decodeSpanText);
const pages: PageModel[] = [];
for (let n = from ?? 1; n <= last; n++) {
  pages.push(decode(await pdf.readPage(n)));
  if (n % 200 === 0) log(`  página ${n}`);
}
const items = bookHallidayResolucaoV1.buildItems!(pages);
const figures = hallidayFigures(pages, items);
log(`${items.length} resoluções montadas, ${figures.length} figuras achadas`);

// ─── De resolução a questão ─────────────────────────────────────────────────

/** A chave da resolução → o nó da questão em que a aprovação a escreveu. */
const nodeOfKey = new Map<string, string>();
const approved = await prisma.scanItem.findMany({
  where: { run: { publicationId: SOL }, kind: "RESOLUTION", documentNodeId: { not: null } },
  orderBy: { approvedAt: "asc" },
  select: { key: true, documentNodeId: true },
});
for (const item of approved) nodeOfKey.set(item.key, item.documentNodeId!);
const rejectedKeys = new Set(
  (
    await prisma.scanItem.findMany({
      where: { run: { publicationId: SOL }, kind: "RESOLUTION", documentNodeId: null },
      select: { key: true, reviewState: true },
    })
  )
    .filter((item) => !nodeOfKey.has(item.key))
    .map((item) => item.key),
);

interface Structure {
  readonly nodeId: string;
  readonly questionId: string;
  readonly children: readonly { nodeId: string; questionId: string; label: string | null }[];
}
const structures = new Map<string, Structure | null>();
async function structureOf(nodeId: string): Promise<Structure | null> {
  if (structures.has(nodeId)) return structures.get(nodeId)!;
  const node = await prisma.documentNode.findUnique({ where: { id: nodeId }, select: { questionId: true } });
  let found: Structure | null = null;
  if (node?.questionId) {
    const children = await prisma.documentNode.findMany({
      where: { parentId: nodeId, questionId: { not: null }, deletedAt: null },
      orderBy: { sortKey: "asc" },
      select: { id: true, originalLabel: true, questionId: true },
    });
    found = {
      nodeId,
      questionId: node.questionId,
      children: children.map((child) => ({ nodeId: child.id, questionId: child.questionId!, label: child.originalLabel })),
    };
  }
  structures.set(nodeId, found);
  return found;
}

/** As Resoluções de hoje (lidas na hora: a figura anterior da mesma questão já pode ter escrito). */
async function solutionsOf(structure: Structure) {
  const rows = await prisma.question.findMany({
    where: { id: { in: [structure.questionId, ...structure.children.map((child) => child.questionId)] } },
    select: { id: true, solutionLatex: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row.solutionLatex]));
  return {
    parent: { nodeId: structure.nodeId, questionId: structure.questionId, solutionLatex: byId.get(structure.questionId) ?? "" },
    children: structure.children.map((child) => ({ ...child, solutionLatex: byId.get(child.questionId) ?? "" })),
  };
}

// ─── O ensaio e a aplicação ─────────────────────────────────────────────────

const tally = {
  figuras: figures.length,
  comResolucao: 0,
  semResolucaoQueCubra: 0,
  resolucaoSemQuestao: 0,
  resolucaoRejeitada: 0,
  naSubquestao: 0,
  naQuestao: 0,
  jaTinha: 0,
  textoAlheio: 0,
  escritas: 0,
  semArquivo: 0,
  recortesEmPng: 0,
  bytesVetor: 0,
  bytesPng: 0,
};
const questions = new Set<string>();
const unowned: { key: string; page: number; owner: string | null; reason: string }[] = [];
const examples: unknown[] = [];

/** Se o recorte vetorial falhou uma vez (o `pdf-lib` não lê este PDF), o resto vai direto ao PNG: sem reler o livro a cada figura. */
let vectorWorks = true;
const cropper = APPLY ? new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) }) : null;
const assets = APPLY ? new PrismaFigureAssets(storage) : null;

async function handle(figure: HallidayFigure, index: number): Promise<void> {
  const ownerKey = figure.ownerKey;
  const unown = (reason: string, counter: "semResolucaoQueCubra" | "resolucaoSemQuestao" | "resolucaoRejeitada") => {
    tally[counter]++;
    unowned.push({ key: figure.key, page: figure.pageNumber, owner: ownerKey, reason });
  };
  if (ownerKey === null) return unown("nenhuma resolução cobre o gráfico", "semResolucaoQueCubra");
  const nodeId = nodeOfKey.get(ownerKey);
  if (nodeId === undefined) {
    return rejectedKeys.has(ownerKey)
      ? unown("a resolução foi rejeitada na varredura", "resolucaoRejeitada")
      : unown("a resolução não foi escrita em nenhuma questão", "resolucaoSemQuestao");
  }
  const structure = await structureOf(nodeId);
  if (structure === null) return unown("o nó da resolução não tem questão", "resolucaoSemQuestao");
  tally.comResolucao++;

  const { parent, children } = await solutionsOf(structure);
  const target = chooseTarget(parent, children, figure.letter);
  const name = "<arquivo-da-figura>";
  const probe = writeFigure(target.solutionLatex, {
    key: figure.key,
    block: figureBlock({ key: figure.key, latexName: name, widthFraction: figure.draft.metadata["widthFraction"] }),
    letter: figure.letter,
    inChild: target.inChild,
  });
  if (probe.outcome === "already") {
    tally.jaTinha++;
    return;
  }
  if (probe.outcome === "foreign") {
    tally.textoAlheio++;
    return;
  }
  if (target.inChild) tally.naSubquestao++;
  else tally.naQuestao++;
  questions.add(parent.questionId);

  if (!APPLY) {
    if (examples.length < SAMPLES && index % Math.max(1, Math.floor(figures.length / Math.max(1, SAMPLES))) === 0) {
      examples.push({
        figura: figure.key,
        pagina: figure.pageNumber,
        resolucao: ownerKey,
        parte: figure.letter,
        questao: parent.questionId,
        destino: target.inChild ? `subquestão ${letterOfLabel(children.find((c) => c.questionId === target.questionId)?.label ?? null)}` : "questão",
        tipo: figure.spot.kind,
        recorte: figure.draft.regions[0]!.box,
        resolucaoDepois: probe.solutionLatex,
      });
    }
    return;
  }

  // Recorta e grava os arquivos; depois uma transação por figura escreve o texto e a âncora.
  const draft = figure.draft;
  const region = draft.regions[0]!;
  let file;
  try {
    file = await cropper!.crop({ pageNumber: region.pageNumber, box: region.box, kind: vectorWorks ? figure.spot.kind : "raster" });
    if (file.fallbackReason !== undefined && vectorWorks) {
      vectorWorks = false;
      log(`o recorte vetorial falhou (${file.fallbackReason.slice(0, 160)}): as figuras seguintes saem em PNG de 300 DPI`);
    }
  } catch (error) {
    tally.semArquivo++;
    log(`figura ${figure.key}: não recortou (${error instanceof Error ? error.message : String(error)})`);
    return;
  }
  if (file.mimeType === "image/png") tally.recortesEmPng++;
  const saved = await assets!.save({
    workspaceId: publication.workspaceId,
    publicationId: SOL,
    file,
    label: `res-${figure.key.replace(/^FIGURE:/, "").replace(/:/g, "-")}`,
    pageNumber: figure.pageNumber,
  });
  if (file.mimeType === "image/png") tally.bytesPng += file.content.length;
  else tally.bytesVetor += file.content.length;
  // O recorte é da questão de primeiro nível, que compõe as filhas (como na aprovação da Resolução).
  await prisma.asset.update({ where: { id: saved.assetId }, data: { questionId: parent.questionId } });
  const block = figureBlock({ key: figure.key, latexName: saved.latexName, widthFraction: draft.metadata["widthFraction"] });

  const outcome = await prisma.$transaction(
    async (tx) => {
      const row = await tx.question.findUniqueOrThrow({ where: { id: target.questionId }, select: { solutionLatex: true } });
      const write = writeFigure(row.solutionLatex, { key: figure.key, block, letter: figure.letter, inChild: target.inChild });
      if (write.outcome !== "written") return write.outcome;
      await appendQuestionRevision(tx, {
        questionId: target.questionId,
        origin: "SYSTEM",
        summary: `figura da Resolução do Halliday acrescentada à resolução (p. ${figure.pageNumber}, ${figure.key})`,
      });
      await tx.question.update({ where: { id: target.questionId }, data: { solutionLatex: write.solutionLatex } });
      const anchor = await tx.sourceAnchor.create({
        data: {
          publicationId: SOL,
          sourceAssetId: sourceAsset.id,
          pageNumber: region.pageNumber,
          xNormalized: region.box.x,
          yNormalized: region.box.y,
          widthNormalized: region.box.width,
          heightNormalized: region.box.height,
          sourceText: "",
          extractionMethod: `scan:${bookHallidayResolucaoV1.id}@figuras`,
          extractionModel: null,
          metadataJson: JSON.stringify({ itemKey: figure.key, resolutionKey: ownerKey, role: "ILLUSTRATION", figuresPass: true, crossResolution: true }),
          cropAssetId: saved.assetId,
        },
        select: { id: true },
      });
      const links = await tx.documentNodeAnchor.findMany({
        where: { documentNodeId: target.nodeId },
        orderBy: { sortOrder: "asc" },
        select: { sourceAnchorId: true, role: true },
      });
      const kept: NodeAnchorLink[] = links.map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
      await writeNodeAnchors(tx, target.nodeId, planNodeAnchors([...kept, { sourceAnchorId: anchor.id, role: "ILLUSTRATION" }]));
      return "written" as const;
    },
    { timeout: 60_000, maxWait: 30_000 },
  );
  if (outcome === "written") tally.escritas++;
  else if (outcome === "already") tally.jaTinha++;
  else tally.textoAlheio++;
}

for (const [index, figure] of figures.entries()) {
  if (index > 0 && index % 250 === 0) log(`  ${index}/${figures.length}`);
  await handle(figure, index);
}

const report = {
  modo: APPLY ? "aplicado" : "ensaio",
  paginas: `${from}-${last}`,
  ...tally,
  questoesComFigura: questions.size,
  semDono: unowned.length,
  semDonoPorMotivo: unowned.reduce<Record<string, number>>((acc, entry) => ({ ...acc, [entry.reason]: (acc[entry.reason] ?? 0) + 1 }), {}),
  exemplos: examples,
  semDonoLista: unowned.slice(0, 200),
};
log("resultado", JSON.stringify({ ...report, exemplos: undefined, semDonoLista: undefined }));
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
else if (!APPLY) console.log(JSON.stringify(examples, null, 1));
process.exit(0);
