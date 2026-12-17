/**
 * Confere a árvore de um exame ANPEC já carregada (apply-anpec-prova.ts) contra o gabarito e escreve os .tex de cada prova
 * para o shell compilar (o Bun só escreve; o pdflatex roda fora dele).
 *
 *   DATABASE_URL=file:<banco> mise exec -- bun --conditions=react-server run scripts/verificar-anpec-prova.ts \
 *     --ano <AAAA> [--gabarito <gabarito.json>] [--saida <pasta>] [--publicacao <id>]
 *
 * Resoluções copiadas dos livros (ADR 0025): entram no .tex, abaixo de cada item, para o pdflatex provar que compilam. Em ano sem
 * gabarito, a Resposta só é aceita se vier com a tag `resposta-do-livro` (veredito do livro) e for V ou F; o `\fbox{?}` herdado
 * de um livro não é problema da prova (o item leva `resolucao-revisar`): é contado à parte.
 *
 * Só lê o banco. Sai com código 1 se algum item ficar sem Resposta, se a Resposta não bater com o gabarito, se faltar
 * subquestão ou se o LaTeX tiver `\fbox{?}`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { storage as storageProvider } from "@infrastructure/composition";
import { prisma } from "@infrastructure/database/sqlite/client";
import { assetLatexName } from "@modules/assets/domain/asset-latex-name";
import { asStorageKey } from "@/shared/ports/storage-provider";
import { QUESTION_PREVIEW_PROFILE } from "@modules/rendering/domain/latex-profile";

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const ANO = Number(option("ano"));
if (!Number.isInteger(ANO)) throw new Error("Informe --ano <AAAA>.");
const ROOT = process.env["ANPEC_PROVAS_DIR"] ?? "/home/chico/lbb-ensaios/anpec/provas";
const GABARITO = option("gabarito") ?? path.join(ROOT, String(ANO), "rascunho", "gabarito.json");
const OUT = option("saida") ?? path.join(ROOT, String(ANO), "verificacao");
const TRANSCRICAO = path.join(ROOT, String(ANO), "transcricao.json");
const PUBLICATION =
  option("publicacao") ?? (JSON.parse(readFileSync(TRANSCRICAO, "utf8")) as { publicacao?: string }).publicacao;
if (!PUBLICATION) throw new Error("Informe --publicacao <id> (ou `publicacao` na transcrição).");
mkdirSync(OUT, { recursive: true });

type Gabarito = Record<string, Record<string, { tipo: string; valores: string[]; anuladas: number[] }>>;
// 1990–1992: a ANPEC não divulgou gabarito. `semGabarito` na transcrição dispensa o arquivo; as Respostas ficam vazias (ADR 0025: nada se deduz) e os itens valem pelo impresso.
const SEM_GABARITO = (JSON.parse(readFileSync(TRANSCRICAO, "utf8")) as { semGabarito?: boolean }).semGabarito === true;
const gabarito = SEM_GABARITO ? {} : (JSON.parse(readFileSync(GABARITO, "utf8")) as { gabarito: Gabarito }).gabarito;

const nodes = await prisma.documentNode.findMany({
  where: { publicationId: PUBLICATION, deletedAt: null },
  orderBy: { sortKey: "asc" },
  select: {
    id: true,
    parentId: true,
    kind: true,
    title: true,
    originalLabel: true,
    bodyLatex: true,
    question: {
      select: {
        statementLatex: true,
        answerLatex: true,
        solutionLatex: true,
        boundToParent: true,
        year: true,
        board: true,
        nickname: true,
        tags: { select: { tag: { select: { name: true } } } },
      },
    },
  },
});
/** Os recortes das figuras: cada um é copiado do storage para a pasta de saída com o nome que o `\\includegraphics` cita. */
const cropAssets = await prisma.asset.findMany({
  where: { publicationId: PUBLICATION, kind: "CROP", questionId: { not: null } },
  select: { storageKey: true, sha256: true, mimeType: true, originalFilename: true },
});
const figureFiles = cropAssets.map((asset) => ({ asset, name: assetLatexName({ sha256: asset.sha256, mimeType: asset.mimeType, originalFilename: asset.originalFilename }) }));
const children = (id: string | null) => nodes.filter((node) => node.parentId === id);
const problems: string[] = [];
const hasTag = (question: { tags: { tag: { name: string } }[] } | null, name: string) => question?.tags.some((link) => link.tag.name === name) ?? false;
const isBookAnswer = (question: { answerLatex: string; tags: { tag: { name: string } }[] }) => hasTag(question, "resposta-do-livro") && (question.answerLatex === "V" || question.answerLatex === "F");
const solutionStats = { comResolucao: 0, comSimboloIlegivel: 0, respostasDoLivro: 0 };
/** A Resolução copiada, em pequeno, abaixo do item: compila junto com a prova. */
const solutionBlock = (question: { solutionLatex: string }): string[] => {
  if (question.solutionLatex.trim() === "") return [];
  solutionStats.comResolucao++;
  if (/\\fbox\{\?\}/.test(question.solutionLatex)) solutionStats.comSimboloIlegivel++;
  return ["\\begin{quote}\\small", question.solutionLatex, "\\end{quote}"];
};
const rows: string[] = [];
const slugOf = (title: string): string =>
  title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z]+/g, "-");

for (const chapter of children(null).filter((node) => node.kind === "CHAPTER")) {
  const slug = slugOf(chapter.title ?? "");
  const pieces: string[] = [];
  let questions = 0;
  let subs = 0;
  let numerics = 0;
  let answered = 0;
  let annulled = 0;
  const ordered = children(chapter.id).flatMap((node) => (node.kind === "SECTION" && !node.bodyLatex ? [node, ...children(node.id)] : [node]));
  for (const node of ordered) {
    if (node.kind === "SECTION") {
      pieces.push(`\\subsection*{${node.title}}`);
      if (node.bodyLatex) pieces.push(node.bodyLatex);
      continue;
    }
    if (node.kind !== "QUESTION" || node.question === null) continue;
    questions++;
    const items = children(node.id).filter((child) => child.question !== null);
    const sectionTitle = nodes.find((n) => n.id === node.parentId)?.title;
    const inDiscursive = sectionTitle === "Prova discursiva";
    // Estatística 2022: a seção "Prova B" tem gabarito próprio (`estatistica-b`) e a mesma numeração da prova A
    const gSlug = sectionTitle === "Prova B" ? `${slug}-b` : slug;
    const gKey = inDiscursive ? null : gabarito[gSlug]?.[node.originalLabel ?? ""];
    const body: string[] = [`\\paragraph{Questão ${node.originalLabel}} {\\small\\texttt{${(node.question.nickname ?? "").replace(/_/g, "\\_")}}}`, node.question.statementLatex];
    if (items.length > 0) {
      body.push("\\begin{enumerate}[label={\\textbf{(\\arabic*)}},start=0]");
      for (const item of items) {
        subs++;
        const answer = item.question!.answerLatex;
        body.push(`\\item ${item.question!.statementLatex}${answer === "" ? "" : ` \\hfill\\textbf{[${answer}]}`}`, ...solutionBlock(item.question!));
        if (item.question!.boundToParent) problems.push(`${node.question.nickname}: subquestão presa`);
        if (item.question!.board !== "ANPEC" || item.question!.year !== ANO) problems.push(`${item.question!.nickname}: banca/ano`);
        if (answer !== "") answered++;
        if (answer === "Anulado") annulled++;
      }
      body.push("\\end{enumerate}");
    } else {
      numerics++;
      if (node.question.answerLatex !== "") answered++;
      if (node.question.answerLatex === "Anulado") annulled++;
      body.push(`\\hfill\\textbf{[Resposta: ${node.question.answerLatex}]}`);
    }
    body.push(...solutionBlock(node.question));
    if (node.question.nickname !== `ANPEC:${ANO}:${gSlug}:${node.originalLabel}` && !inDiscursive) problems.push(`${gSlug} Q${node.originalLabel}: chave ${node.question.nickname}`);
    // Conferência com o gabarito
    if (SEM_GABARITO && !inDiscursive) {
      if (node.question.answerLatex !== "" && !isBookAnswer(node.question)) problems.push(`${gSlug} Q${node.originalLabel}: Resposta ${node.question.answerLatex} num ano sem gabarito`);
      items.forEach((item, index) => {
        if (item.question!.answerLatex !== "" && !isBookAnswer(item.question!)) problems.push(`${gSlug} Q${node.originalLabel} (${index}): Resposta ${item.question!.answerLatex} num ano sem gabarito`);
        if (isBookAnswer(item.question!)) solutionStats.respostasDoLivro++;
        if (item.originalLabel !== `(${index})`) problems.push(`${gSlug} Q${node.originalLabel}: rótulo ${item.originalLabel}`);
      });
    } else if (gKey !== undefined && gKey !== null) {
      if (gKey.tipo === "numerica") {
        const want = gKey.anuladas.includes(0) ? "Anulado" : gKey.valores[0];
        if (items.length > 0 || node.question.answerLatex !== want) problems.push(`${gSlug} Q${node.originalLabel}: numérica ${node.question.answerLatex} ≠ ${want}`);
      } else {
        // O gabarito diz quantos itens a questão tem (2000: 3 ou 4; 1998: de 3 a 6)
        if (items.length !== gKey.valores.length) problems.push(`${gSlug} Q${node.originalLabel}: ${items.length} subquestões (gabarito: ${gKey.valores.length})`);
        items.forEach((item, index) => {
          const want = gKey.anuladas.includes(index) ? "Anulado" : gKey.valores[index];
          if (item.question!.answerLatex !== want) problems.push(`${gSlug} Q${node.originalLabel} (${index}): ${item.question!.answerLatex} ≠ ${want}`);
          if (item.originalLabel !== `(${index})`) problems.push(`${gSlug} Q${node.originalLabel}: rótulo ${item.originalLabel}`);
        });
      }
    } else if (!inDiscursive) {
      problems.push(`${gSlug} Q${node.originalLabel}: sem linha no gabarito`);
    }
    pieces.push(body.join("\n"));
  }
  const tex = [
    `\\documentclass[11pt]{article}`,
    `\\usepackage[a4paper,margin=2cm]{geometry}`,
    ...QUESTION_PREVIEW_PROFILE.preamble,
    `\\begin{document}`,
    `\\section*{${chapter.title}}`,
    ...pieces,
    `\\end{document}`,
  ].join("\n");
  // o \fbox{?} que veio da Resolução de um livro é contado à parte; o da prova em si é problema
  if (/\\fbox\{\?\}/.test(tex.replace(/\\begin\{quote\}\\small[\s\S]*?\\end\{quote\}/g, ""))) problems.push(`${slug}: \\fbox{?} no LaTeX`);
  for (const [, name] of tex.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
    const figure = figureFiles.find((entry) => entry.name === name);
    if (!figure) {
      problems.push(`${slug}: o \\includegraphics{${name}} não tem recorte no acervo`);
      continue;
    }
    writeFileSync(path.join(OUT, name!), (await storageProvider().get(asStorageKey(figure.asset.storageKey))).content);
  }
  writeFileSync(path.join(OUT, `${slug}.tex`), tex);
  rows.push(`${chapter.title}: ${questions} questões, ${subs} subquestões, ${numerics} sem filhas, ${answered} respostas, ${annulled} anuladas`);
}
console.log(rows.join("\n"));
console.log(`Resoluções copiadas: ${solutionStats.comResolucao} nós com Resolução, ${solutionStats.comSimboloIlegivel} com \\fbox{?} herdado do livro, ${solutionStats.respostasDoLivro} Respostas do livro (ano sem gabarito)`);
console.log(problems.length === 0 ? (SEM_GABARITO ? "CONFERÊNCIA OK: ano sem gabarito, todas as Respostas vazias" : "CONFERÊNCIA OK: todas as Respostas batem com o gabarito") : `PROBLEMAS (${problems.length}):\n${problems.join("\n")}`);
process.exit(problems.length === 0 ? 0 : 1);
