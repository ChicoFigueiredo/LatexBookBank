/**
 * Captura e aprova os livros da biblioteca **Estatística** com os perfis `book-*-estatistica-*`.
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-estat-morettin-salsa-anpec.ts --livro morettin|salsa|anpec|anpec5|stockwatson [--respostas]
 *     [--etapa capturar|aprovar|tudo] [--paginas A-B] [--sem-visao | --ia | --contar] [--nova] [--substituir] [--paralelo N] [--aplicar] [--cache <pasta>] [--exportar-faltas <pasta>] [--saida <json>]
 *
 * As publicações (PDF digital já importado do Calibre) existem no banco; o script não importa nada:
 *
 *   capturar  a varredura da publicação com o perfil do livro (`--respostas`: o perfil das respostas do fim do livro,
 *             nas páginas dele; a aprovação liga cada resposta ao problema já aprovado do mesmo livro);
 *   aprovar   aceita o pendente e aprova pela aprovação de sempre (a raiz da publicação).
 *
 * `--sem-visao` captura com `recognizeMath: "never"` (a contagem do que iria à visão, sem IA). A visão só é chamada com
 * `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e do prompt: sem `--ia`
 * o script só lê o cache e PARA na primeira leitura que faltar. Na nuvem (OpenRouter) as variáveis vêm de
 * `source /mnt/bak/LatexBookBank/ferramentas-sessao/nuvem/env.sh` (sem a placa); na placa local, a chamada passa pelo turno:
 * `/mnt/bak/LatexBookBank/ferramentas-sessao/gpu-turno.sh bun … --ia`.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e
 * depois de um backup, lendo só o cache (sem IA):
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-estat-morettin-salsa-anpec.ts --livro morettin --etapa tudo --aplicar --cache /mnt/bak/LatexBookBank/ensaios/estatistica-cache
 *   (e de novo com --respostas, depois que o livro está aprovado)
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { VisionMathRecognizer, effectiveVisionPrompt } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { anpecAnswerMath, normalizesAnswerMath } from "@modules/scan/domain/profiles/anpec-respostas-latex";
import { lettersOfMarks, lettersOfResolution } from "@modules/scan/domain/profiles/book-anpec-estatistica-v1";
import { toledoAnswers } from "@modules/scan/domain/profiles/toledo-answers";
import { reviewScan } from "@modules/scan/application/review-scan";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { repairLatex } from "@modules/scan/domain/latex-repair";
import { letterDotToParen } from "@modules/scan/domain/profiles/estat-layout";
import { MathRecognitionError, type MathRecognitionProvider, type MathRecognitionRequest } from "@shared/ports/math-recognition";

// ─── Os três livros (publicações já importadas na biblioteca Estatística) ──────

interface Book {
  readonly publicationId: string;
  readonly profile: string;
  /** O perfil e as páginas das respostas do fim do livro, quando há. */
  readonly answers?: { readonly profile: string; readonly pages: readonly [number, number] };
  readonly label: string;
}

const BOOKS: Readonly<Record<string, Book>> = {
  // Questões ANPEC: Microeconomia, 2ª ed. (2003 a 2012 e a prova de 2002 no fim; 406 páginas; a resolução é intercalada).
  micro: {
    publicationId: "52cbb258-17e4-4ff8-97ab-11f277c79bef",
    profile: "book-anpec-micro-v1",
    answers: { profile: "book-anpec-micro-respostas-v1", pages: [1, 406] },
    label: "Questões ANPEC: Microeconomia (2ª ed.)",
  },
  morettin: {
    publicationId: "bab1c91f-bfd7-401f-ab0d-921c6509f510",
    profile: "book-morettin-estatistica-v1",
    answers: { profile: "book-morettin-estatistica-respostas-v1", pages: [539, 552] },
    label: "Morettin e Bussab",
  },
  salsa: { publicationId: "bdf96841-f343-412f-bd69-5042f9b547ef", profile: "book-salsa-estatistica-v1", label: "Salsa e outros" },
  anpec: {
    publicationId: "1ef5cbe6-376e-43fc-93e3-c40b9ec4351a",
    profile: "book-anpec-estatistica-v1",
    // As resoluções estão intercaladas com as questões: a varredura de respostas lê o livro todo.
    answers: { profile: "book-anpec-estatistica-respostas-v1", pages: [1, 358] },
    label: "Questões ANPEC: Estatística",
  },
  // A 5ª edição (2006 a 2015, Schmidt, Elsevier, A4, 318 páginas; a conta é imagem: a visão lê o recorte do item). Os outros
  // quatro livros da série (Matemática, Microeconomia, Macroeconomia, Economia Brasileira) entram aqui com `anpecLayout5ed`.
  anpec5: {
    publicationId: "ed3b8165-ba5c-471a-8efe-172a4de975c6",
    profile: "book-anpec-estatistica-5ed-v1",
    answers: { profile: "book-anpec-estatistica-5ed-respostas-v1", pages: [1, 318] },
    label: "Questões ANPEC: Estatística 2006-2015 (5ª ed.)",
  },
  // Introduction to Econometrics (Stock e Watson, 4ª ed., 2018, em inglês, PDF digital, 805 páginas). O livro não traz respostas: só o perfil do texto.
  stockwatson: {
    publicationId: "4f1f86d0-70ca-45c4-8d85-d492036e482a",
    profile: "book-stock-watson-v1",
    label: "Stock e Watson: Introduction to Econometrics (4ª ed.)",
  },
  // Matemática (Calibre 2685, 334 páginas): a mesma diagramação, com o nome das fontes embaralhado (`anpecLayout5ed` com `boldFont`).
  mat: {
    publicationId: "e1da0c84-19c7-4ba2-9b79-0fde985b6a37",
    profile: "book-anpec-matematica-5ed-v1",
    answers: { profile: "book-anpec-matematica-5ed-respostas-v1", pages: [1, 334] },
    label: "Questões ANPEC: Matemática 2006-2015 (5ª ed.)",
  },
  // Questões ANPEC: MacroEconomia (2ª ed., 2012, Elsevier, 440 páginas, 482 x 680 pt): a diagramação da 2ª ed. de Estatística, com a conta em
  // texto de fontes sem Unicode (`anpec-macro-symbols.ts`) e os gráficos como figura. O Gabarito e o Material complementar vêm depois do texto.
  anpecmacro: {
    publicationId: "741cdf3a-ea22-4210-b8f1-135b7548379d",
    profile: "book-anpec-macro-v1",
    answers: { profile: "book-anpec-macro-respostas-v1", pages: [1, 440] },
    label: "Questões ANPEC: MacroEconomia",
  },
  // Toledo e Ovalle, Estatística Básica (2ª ed., Atlas, escaneada com OCR sem acentos): a camada dá a estrutura, a visão lê todo o texto.
  // As respostas e resoluções do fim de cada capítulo estão nas páginas de respostas (o perfil acha as páginas no livro todo). Só até a 457: ler a 458 (bibliografia) trava a leitura do pdf.js neste livro.
  toledo: {
    publicationId: "b28c7fed-d2c4-4290-9479-f145e357350f",
    profile: "book-toledo-estatistica-v1",
    answers: { profile: "book-toledo-estatistica-respostas-v1", pages: [1, 457] },
    label: "Toledo e Ovalle: Estatística Básica",
  },
  // Teoria dos Jogos (Fiani, 3ª ed., livro-texto escaneado com camada de OCR, 398 páginas; respostas do fim nas pp. 369–389 do PDF).
  fiani: {
    publicationId: "1872120a-8d26-4554-8bcf-15da9f0055d9",
    profile: "book-fiani-teoria-jogos-v1",
    answers: { profile: "book-fiani-respostas-v1", pages: [369, 389] },
    label: "Fiani, Teoria dos Jogos",
  },
  // MacroEconomia: Provas da ANPEC resolvidas e comentadas, 1997 a 2006 (Bittencourt, Ataliba e Suliano, 2006): PDF escaneado (326 páginas, camada de OCR do ABBYY),
  // organizado por assunto. O veredito e o comentário de cada item vêm na varredura de respostas (um `ANSWER` por item, que vira a Resolução da subquestão).
  anpecbitt: {
    publicationId: "ddb1545b-23e2-4976-91e1-356024d1a435",
    profile: "book-anpec-bittencourt-v1",
    answers: { profile: "book-anpec-bittencourt-respostas-v1", pages: [1, 326] },
    label: "ANPEC Macroeconomia (Bittencourt)",
  },
  // Questões ANPEC: Economia Brasileira (1ª ed., 2014, Elsevier, 416 páginas carta): o ePub convertido pelo Calibre, com a marca d'água do conversor
  // na camada de texto (mobília), as discursivas numa seção própria de cada capítulo e as resoluções intercaladas com as questões.
  anpecbras: {
    publicationId: "fb4a884f-1a14-473c-84ad-dfc12a3cef6d",
    profile: "book-anpec-economia-brasileira-v1",
    answers: { profile: "book-anpec-economia-brasileira-respostas-v1", pages: [1, 416] },
    label: "Questões ANPEC: Economia Brasileira",
  },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const BOOK = option("livro") ?? "";
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
/** `--tolerar-faltas`: sem `--ia`, a leitura que o cache não tem deixa o item sem leitura (como o erro da IA deixa), em vez de parar a varredura. */
const TOLERATE_MISSING = flag("tolerar-faltas");
const APPLY = flag("aplicar");
const CACHE_DIR =
  option("cache") ??
  (BOOK === "micro"
    ? "/mnt/bak/LatexBookBank/ensaios/anpec-micro-cache"
    : BOOK === "anpec5"
      ? "/mnt/bak/LatexBookBank/ensaios/anpec-estatistica5-cache"
      : BOOK === "mat"
        ? "/mnt/bak/LatexBookBank/ensaios/anpec-matematica-cache"
        : BOOK === "anpecmacro"
          ? "/mnt/bak/LatexBookBank/ensaios/anpec-macro-cache"
          : BOOK === "anpecbras"
            ? "/mnt/bak/LatexBookBank/ensaios/anpec-economia-brasileira-cache"
            : BOOK === "anpecbitt"
              ? "/mnt/bak/LatexBookBank/ensaios/anpec-bittencourt-cache"
              : BOOK === "stockwatson"
                ? "/mnt/bak/LatexBookBank/ensaios/stock-watson-cache"
                : BOOK === "fiani"
                  ? "/mnt/bak/LatexBookBank/ensaios/fiani-cache"
                  : BOOK === "toledo"
                    ? "/mnt/bak/LatexBookBank/ensaios/toledo-cache"
                    : "/mnt/bak/LatexBookBank/ensaios/estatistica-cache");
/**
 * `--exportar-faltas <pasta>`: sem `--ia`, cada leitura que o cache não tem é gravada na pasta (o recorte em PNG, o prompt
 * exato, o modo e a chave do cache, um JSON por falta) e o item fica sem leitura, como em `--tolerar-faltas`. Quem lê as
 * imagens (o Claude, por subagentes) grava a resposta de volta no cache com `scripts/preencher-cache-faltas.ts`.
 */
const EXPORT_DIR = option("exportar-faltas");
const OUT = option("saida");
const ANSWERS = flag("respostas");
/** `--substituir`: a carga nova do livro entra no lugar da antiga (os nós vivos vão para a lixeira na mesma transação da aprovação). Só sem `--respostas`. */
const REPLACE = flag("substituir");
if (REPLACE && ANSWERS) throw new Error("--substituir vale só para a captura do livro (sem --respostas): as respostas se juntam ao livro já aprovado.");
const NO_VISION = flag("sem-visao");
/** `--paralelo N`: N leituras da visão em voo ao mesmo tempo (padrão 1). O cache e a fila do banco aguentam; a IA remota ganha tempo. */
const PARALLEL = Math.max(1, Number(option("paralelo") ?? 1) || 1);
const PAGES = option("paginas")?.split("-").map(Number);

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
mkdirSync(CACHE_DIR, { recursive: true });

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

// ─── Temperatura e cache da visão (o mesmo do apply-fme-1000) ───────────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function cpuTemp(): number | null {
  try {
    for (const dir of readdirSync("/sys/class/hwmon")) {
      const base = path.join("/sys/class/hwmon", dir);
      if (readFileSync(path.join(base, "name"), "utf8").trim() === "k10temp") {
        return Number(readFileSync(path.join(base, "temp1_input"), "utf8")) / 1000;
      }
    }
  } catch {
    // sem sensor, nunca pausa
  }
  return null;
}

function gpuTemp(): number | null {
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=temperature.gpu", "--format=csv,noheader"], { encoding: "utf8", timeout: 10_000 });
    const value = Number.parseFloat(out.trim().split("\n")[0] ?? "");
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Acima de 85 °C (CPU ou placa), espera as duas voltarem a 75 °C. */
async function waitCool(): Promise<void> {
  let cpu = cpuTemp();
  let gpu = gpuTemp();
  if (Math.max(cpu ?? 0, gpu ?? 0) <= 85) return;
  log(`pausa térmica: CPU ${cpu} °C, placa ${gpu} °C`);
  while (Math.max(cpu ?? 0, gpu ?? 0) > 75) {
    await sleep(15_000);
    cpu = cpuTemp();
    gpu = gpuTemp();
  }
  log(`voltou: CPU ${cpu} °C, placa ${gpu} °C`);
}

const callLog = path.join(CACHE_DIR, "chamadas.jsonl");
const stats = { hits: 0, calls: 0, misses: 0, ms: 0 };

const exported = new Set<string>();

/** `--exportar-faltas`: grava o recorte e o pedido exato da leitura que falta (uma vez por chave). */
function exportMissing(key: string, request: MathRecognitionRequest): void {
  if (EXPORT_DIR === undefined || exported.has(key)) return;
  exported.add(key);
  mkdirSync(EXPORT_DIR, { recursive: true });
  writeFileSync(path.join(EXPORT_DIR, `${key}.png`), request.image);
  writeFileSync(
    path.join(EXPORT_DIR, `${key}.json`),
    JSON.stringify(
      { key, book: BOOK, respostas: ANSWERS, mode: request.mode, prompt: effectiveVisionPrompt(request), promptDoPerfil: request.prompt ?? null, mimeType: request.mimeType, bytes: request.image.length, image: `${key}.png`, at: new Date().toISOString() },
      null,
      1,
    ),
  );
}

/** O reconhecedor com cache: a chave é o conteúdo da imagem, o modo e o prompt. */
function cachedRecognizer(inner: MathRecognitionProvider | null): MathRecognitionProvider {
  return {
    id: inner?.id ?? "cache",
    async recognize(request) {
      const key = createHash("sha256").update(request.image).update(`|${request.mode}|${request.prompt ?? ""}`).digest("hex");
      const file = path.join(CACHE_DIR, `${key}.json`);
      if (existsSync(file)) {
        stats.hits++;
        return JSON.parse(readFileSync(file, "utf8")).result;
      }
      stats.misses++;
      if (COUNT_ONLY) {
        // Ensaio do cache: conta o que não casa com o código de agora, sem IA e sem aprovar leitura inventada.
        return { latex: "", confidence: null, alternatives: [], providerId: "cache", model: "contagem", durationMs: 0 };
      }
      if (!ALLOW_AI && EXPORT_DIR) {
        exportMissing(key, request);
        // O texto da camada no lugar da leitura (ela "concorda" com a camada): a varredura segue e exporta de uma vez os demais pedaços.
        return { latex: request.layerText ?? "", confidence: null, alternatives: [], providerId: "cache", model: "exportar", durationMs: 0 };
      }
      if (!ALLOW_AI && TOLERATE_MISSING) {
        log(`leitura fora do cache (${key.slice(0, 12)}): o item fica sem leitura (--tolerar-faltas)`);
        throw new MathRecognitionError("leitura fora do cache", "cache");
      }
      if (!ALLOW_AI || inner === null) {
        throw new Error(`leitura fora do cache (${key.slice(0, 12)}) e a IA não foi liberada (--ia): nada foi aprovado`);
      }
      if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch {
        // Falha da IA não vira "sem leitura" em silêncio: tenta mais uma vez, e depois deixa o erro subir.
        await sleep(5000);
        if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
        try {
          result = await inner.recognize(request);
        } catch (second) {
          throw new MathRecognitionError(second instanceof Error ? second.message : String(second), inner.id, second);
        }
      }
      const ms = Date.now() - started;
      stats.calls++;
      stats.ms += ms;
      writeFileSync(file, JSON.stringify({ key, mode: request.mode, prompt: request.prompt ?? null, bytes: request.image.length, at: new Date().toISOString(), ms, result }));
      appendFileSync(callLog, `${JSON.stringify({ key, ms, at: new Date().toISOString() })}\n`);
      await sleep(Number(process.env["AI_AFTER_CALL_MS"] ?? 700));
      return result;
    },
  };
}

const aiModel = process.env["AI_VISION_MODEL"] ?? "gemma3:12b";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const cached = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));

/**
 * Duas correções de forma na leitura da visão da ANPEC, feitas na saída (o cache guarda a leitura crua; a letra entra
 * na leitura nova e na que veio do cache):
 *
 * - a resolução traz o gabarito de cada item como "(0) Falso.": ele passa a abrir parágrafo pela letra ("a) Falso."),
 *   que é o que a aprovação usa para repartir a resposta pelas subquestões a) a e) da questão;
 * - o enunciado traz os itens com a marca do livro (⓪ a ④, que a visão escreve `$\odot$`, `$\textcircled{1}$`…): ela
 *   vira a letra ("a)" a "e)"), que é a marca que o divisor de subquestões reconhece.
 */
const recognizer: MathRecognitionProvider =
  (BOOK.startsWith("anpec") || BOOK === "mat" || BOOK === "micro")
    ? {
        id: cached.id,
        recognize: async (request) => {
          const result = await cached.recognize(request);
          return { ...result, latex: ANSWERS ? (BOOK === "anpecbitt" ? result.latex : lettersOfResolution(normalizesAnswerMath(BOOK) ? anpecAnswerMath(result.latex) : result.latex)) : lettersOfMarks(result.latex, false) };
        },
      }
    : BOOK === "toledo" && ANSWERS
      ? {
          id: cached.id,
          // A página de respostas volta no formato do bloco (`Exercícios <grupo>` e `<número>. <texto>`); o grupo vem do prompt da página.
          recognize: async (request) => {
            const result = await cached.recognize(request);
            const group = /a lista é a `([^`]+)`/.exec(request.prompt ?? "")?.[1] ?? "auto";
            return { ...result, latex: toledoAnswers(result.latex, group) };
          },
        }
    : BOOK === "stockwatson"
      ? {
          // O conserto determinístico da leitura crua do cache (tabular com mais células que colunas, `\\left` sem `\\right`) e as letras "a." de uma
          // lista que a visão deixou assim viram "a)", o marcador do divisor de subquestões (ADR 0012).
          id: cached.id,
          recognize: async (request) => {
            const result = await cached.recognize(request);
            const fixed = repairLatex(result.latex);
            return { ...result, latex: /crop of ONE exercise/.test(request.prompt ?? "") ? letterDotToParen(fixed) : fixed };
          },
        }
      : cached;

// ─── 2. Capturar ────────────────────────────────────────────────────────────

function pagesOf(book: Book): readonly [number, number] | null {
  if (PAGES && PAGES.length === 2) return [PAGES[0]!, PAGES[1]!];
  return ANSWERS ? (book.answers?.pages ?? null) : null;
}

async function capture(book: Book): Promise<string> {
  const { publicationId, label } = book;
  const store = new PrismaScanStore();
  const storage = storageProvider();
  const figures = createFigurePass({
    assets: new PrismaFigureAssets(storage),
    cropper: ({ bytes, pdf }) => new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) }),
  });
  const { run, reused } = await startScan(
    {
      store,
      sources: new PrismaScanSources(),
      runner: { ensure: () => undefined, isRunning: () => false },
      sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    },
    {
      publicationId,
      profileId: ANSWERS ? book.answers!.profile : book.profile,
      recognizeMath: NO_VISION ? "never" : "auto",
      ...(flag("nova") ? { forceNew: true } : {}),
      ...(pagesOf(book) ? { pageFrom: pagesOf(book)![0], pageTo: pagesOf(book)![1] } : {}),
    },
  );
  if (reused && run.state === "READY_FOR_REVIEW") {
    log(`${label}: a varredura ${run.id.slice(0, 8)} já está pronta`);
    return run.id;
  }
  const started = Date.now();
  await runScan(
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel, { concurrency: PARALLEL }) },
    run.id,
  );
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`${label}: varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.misses} fora do cache, ${stats.calls} da IA, ${Math.round(stats.ms / 60000)} min de placa)`);
  return run.id;
}

// ─── 3. Aprovar ─────────────────────────────────────────────────────────────

async function approve(runId: string, label: string) {
  const store = new PrismaScanStore();
  const items = await store.listItems(runId);
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, {
      type: "accept",
      itemIds: pending.slice(start, start + 1000).map((item) => item.id),
    });
  }
  const approval = await approveScan({ store, writer: new PrismaScanApproval({ replaceExisting: REPLACE }) }, { runId, destinationId: null, includeSuggested: true });
  const skippedByReason: Record<string, number> = {};
  for (const skipped of approval.skipped) skippedByReason[skipped.reason] = (skippedByReason[skipped.reason] ?? 0) + 1;
  log(`${label}: aprovação`, JSON.stringify(approval.summary), "de fora:", approval.skipped.length, JSON.stringify(skippedByReason).slice(0, 400), "marcadas:", approval.flagged.length);
  return { summary: approval.summary, skipped: approval.skipped, flagged: approval.flagged };
}

// ─── Execução ───────────────────────────────────────────────────────────────

const book = BOOKS[BOOK];
if (!book) throw new Error(`Informe --livro ${Object.keys(BOOKS).join("|")}`);
if (ANSWERS && !book.answers) throw new Error(`${book.label} não tem perfil de respostas.`);
const report: Record<string, unknown> = { livro: BOOK, publicationId: book.publicationId, respostas: ANSWERS };
const t0 = Date.now();
const runId = await capture(book);
report["runId"] = runId;
report["captureStats"] = { ...stats };
if (STAGE !== "capturar") {
  report["approval"] = await approve(runId, book.label);
  report["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
if (EXPORT_DIR) log(`faltas exportadas: ${exported.size} em ${EXPORT_DIR}`);
log("pronto", JSON.stringify(stats));
process.exit(0);
