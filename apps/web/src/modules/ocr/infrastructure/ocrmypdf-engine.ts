import "server-only";

import { spawn } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  OcrCancelledError,
  OcrFailedError,
  type OcrAvailability,
  type OcrEngine,
  type RecognizeInput,
  type RecognizeResult,
} from "@modules/ocr/application/ocr-engine";

import { OCR_PYTHON_SCRIPT } from "./ocr-python-script";

/**
 * O motor do OCR: o `ocrmypdf` (tesseract por baixo), como processo filho.
 *
 * A configuração saiu de medida, em três páginas do *Aritmética* do Baldor (640 páginas de
 * 1262 x 1789 pt, uma JPEG por página, um carimbo de texto real em todas):
 *
 * - **`--skip-text` sobre uma cópia sem o texto antigo, e não `--redo-ocr`.** O `ocrmypdf` vê o
 *   carimbo e rasteriza a página a 400 dpi — 7000 x 9900 pixels, uns 50 s de CPU por página, 176 s
 *   para duas. E o `--redo-ocr` apaga da leitura a faixa onde o texto real está, que no carimbo é
 *   a largura inteira do rodapé: a última linha do corpo ficava sem texto. Tirar o texto antigo
 *   das páginas que são uma imagem (o script `prep`) resolve as duas coisas, e também troca uma
 *   camada de OCR ruim por uma nova. As páginas com texto de verdade, sem imagem grande, não são
 *   tocadas: o `--skip-text` as pula.
 * - **`--oversample` de pelo menos 150**: o PDF declara 72 dpi, e a 72 o tesseract perdia o que está
 *   sobre fundo colorido. A 150 lê o corpo todo; 200 e 300 não melhoram a prosa e custam o dobro.
 *   Num livro digitalizado a 300 dpi o `--oversample` não faz nada (é piso), e a resolução própria
 *   vale. O piso sobe quando a página é pequena em pontos e pobre em pixels — a *Geometría* do
 *   Baldor declara 600 dpi em 900 pixels de largura, e o 150 não ampliava nada: o tesseract lia um
 *   terço do texto (71 palavras numa página; ampliada 4×, ~200). O `prep` calcula o piso para a
 *   leitura ter uns 3600 pixels no lado maior (`oversample` no JSON dele); na *Aritmética* isso dá
 *   menos de 150, e vale 150.
 * - **`--optimize 0` e `--output-type pdf`**: a imagem fica como está. Sem isso o `ocrmypdf`
 *   recomprime, ou converte para PDF/A e rasteriza. O script `verify` confere no fim, página a
 *   página, que o tamanho e os bytes da imagem são os do original — e recusa o resultado se não.
 * - **`tessdata_best`** (`OCR_TESSDATA_DIR`): acerta um pouco mais que o `tessdata_fast` ("0,89" e
 *   "XXXIV" que o fast errava) por cerca de 10% mais CPU. Vale.
 * - **`--tesseract-timeout 90`**: uma página que trava vira página sem texto, não trabalho parado.
 * - **Paralelismo**: metade das CPUs, no máximo 8 (`OCR_JOBS`). Cada página cabe em uns 100 MB.
 *
 * **Autopausa térmica (ADR 0016): pausa-se entre as passadas, nunca congelando o processo.** O
 * `--tesseract-timeout 90` é relógio de parede (`subprocess.run(timeout=…)` no `ocrmypdf`): um
 * `SIGSTOP` no grupo por minutos faria cada tesseract em andamento estourar o prazo ao voltar, e as
 * até `jobs` páginas dele sairiam sem texto, em silêncio — a pior falha possível aqui. Então, com a
 * pausa ligada (`beforeStep`), a leitura é partida em passadas de `jobs × 12` páginas (o mesmo
 * encadeamento dos grupos de ampliação: cada passada lê as páginas dela e passa adiante o PDF da
 * anterior), e a máquina é consultada antes de **cada processo** que se abre. A pausa cai entre
 * duas passadas, quando nenhum tesseract está vivo, e o relógio dos 90 s nunca corre parado. O
 * custo é uma reescrita do PDF por passada; o pior atraso de reação é o tempo de uma passada.
 *
 * Cancelar mata o grupo de processos inteiro: o `ocrmypdf` abre o ghostscript e o tesseract, e
 * matar só o pai deixaria os filhos comendo CPU.
 */

const OVERSAMPLE_DPI = 150;
const TESSERACT_TIMEOUT_S = 90;
const MAX_JOBS = 8;
/** Com a autopausa térmica, cada passada lê `jobs × isto` páginas: uns 2 min de CPU cheia. */
const PAUSE_ROUNDS_PER_PASS = 12;
/** Linhas de stderr que guardamos para a mensagem de erro. */
const TAIL_LINES = 30;
const CHECK_TTL_MS = 30_000;

export interface OcrmypdfConfig {
  /** O ambiente herdado pelos processos filhos (`PATH` e o resto). */
  readonly baseEnv: NodeJS.ProcessEnv;
  /** `TESSDATA_PREFIX` do processo filho. `null`: a pasta do sistema. */
  readonly tessdataDir: string | null;
  /** `null`: metade das CPUs. */
  readonly jobs: number | null;
  /** Páginas por passada quando há autopausa térmica. Ausente: `jobs × 12`. Os testes baixam isto. */
  readonly pausePassPages?: number;
}

/**
 * A página que o `ocrmypdf` acabou de entregar, a partir do que ele conta com `-v 1`.
 *
 * Cada página escreve `   12 Grafting` (texto enxertado) ou `   12 skipping all processing on
 * this page` (já tinha texto). Uma linha por página, com o número na frente: é o que dá para
 * contar sem barra de progresso, que ele só desenha em terminal.
 */
export function pageDoneIn(line: string): number | null {
  const match = /^\s*(\d+) (?:Grafting|skipping all processing on this page)/.exec(line);
  return match ? Number(match[1]) : null;
}

/** Uma lista de páginas como o `--pages` a lê: `1-4,7,9-10`. */
export function pageSpec(pages: readonly number[]): string {
  const parts: string[] = [];
  for (let index = 0; index < pages.length; ) {
    let end = index;
    while (end + 1 < pages.length && pages[end + 1] === pages[end]! + 1) end++;
    parts.push(end > index ? `${pages[index]}-${pages[end]}` : String(pages[index]));
    index = end + 1;
  }
  return parts.join(",");
}

interface OcrPass {
  /** `null`: o livro inteiro, sem `--pages`. */
  readonly pages: readonly number[] | null;
  readonly oversample: number;
}

/**
 * Parte cada passada em pedaços de até `size` páginas, para que a autopausa caiba entre elas.
 * Uma passada que já cabe num pedaço fica como está (inclusive o `null` do livro sem `--pages`).
 */
export function splitPasses(passes: readonly OcrPass[], total: number, size: number): OcrPass[] {
  return passes.flatMap((pass) => {
    const pages = pass.pages ?? Array.from({ length: total }, (_, index) => index + 1);
    if (pages.length <= size) return [pass];
    return Array.from({ length: Math.ceil(pages.length / size) }, (_, chunk) => ({
      pages: pages.slice(chunk * size, (chunk + 1) * size),
      oversample: pass.oversample,
    }));
  });
}

export class OcrmypdfEngine implements OcrEngine {
  private checked: { readonly key: string; readonly at: number; readonly value: OcrAvailability } | null = null;

  constructor(private readonly config: OcrmypdfConfig) {}

  async check(languages: string): Promise<OcrAvailability> {
    const key = languages;
    if (this.checked && this.checked.key === key && Date.now() - this.checked.at < CHECK_TTL_MS) {
      return this.checked.value;
    }
    const value = await this.probe(languages);
    this.checked = { key, at: Date.now(), value };
    return value;
  }

  private async probe(languages: string): Promise<OcrAvailability> {
    const env = this.env();
    const [ocrmypdf, tesseract, tesseractLangs, python] = await Promise.all([
      capture("ocrmypdf", ["--version"], env),
      capture("tesseract", ["--version"], env),
      capture("tesseract", ["--list-langs"], env),
      capture("python3", ["-c", "import pikepdf"], env),
    ]);

    if (!ocrmypdf.ok) {
      return unavailable(
        "O ocrmypdf não está instalado (ou não está no PATH). No Ubuntu: sudo apt install ocrmypdf tesseract-ocr." +
          detail(ocrmypdf),
      );
    }
    if (!tesseract.ok || !tesseractLangs.ok) {
      return unavailable("O tesseract não está instalado (ou não está no PATH). No Ubuntu: sudo apt install tesseract-ocr.");
    }
    if (!python.ok) {
      return unavailable("O python3 com pikepdf não foi encontrado. Ele vem com o ocrmypdf: reinstale-o pelo gerenciador de pacotes.");
    }

    const installed = new Set(
      tesseractLangs.stdout
        .split("\n")
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const missing = languages.split("+").filter((language) => !installed.has(language));
    if (missing.length > 0) {
      const where = this.config.tessdataDir ?? "a pasta do sistema";
      return unavailable(
        `O tesseract não tem o idioma ${missing.join(", ")} em ${where}. ` +
          "Baixe o .traineddata (github.com/tesseract-ocr/tessdata_best) e aponte OCR_TESSDATA_DIR para a pasta.",
      );
    }

    const engine = `ocrmypdf ${firstLine(ocrmypdf.stdout)} · ${firstLine(tesseract.stdout || tesseract.stderr)}`;
    return { ok: true, reason: null, engine };
  }

  async recognize(input: RecognizeInput): Promise<RecognizeResult> {
    const availability = await this.check(input.languages);
    if (!availability.ok) throw new OcrFailedError(availability.reason ?? "O OCR não está disponível.");

    const dir = await mkdtemp(path.join(tmpdir(), "lbb-ocr-"));
    try {
      const original = path.join(dir, "original.pdf");
      const prepped = path.join(dir, "prepared.pdf");
      const output = path.join(dir, "recognized.pdf");
      const script = path.join(dir, "lbb_ocr.py");
      await Promise.all([writeFile(original, input.pdf), writeFile(script, OCR_PYTHON_SCRIPT)]);

      // A autopausa térmica: antes de cada processo que se abre, nunca com um vivo (ver o topo).
      const beforeStep = input.beforeStep ?? (async () => {});

      input.onStage("PREPARING");
      await beforeStep();
      const prep = await run("python3", [script, "prep", original, prepped], this.env(), input.signal);
      if (prep.code !== 0) throw new OcrFailedError(`Não deu para preparar o PDF: ${prep.tail}`);
      const prepared = JSON.parse(prep.stdout) as {
        pages: number;
        imagePages: number[];
        oversample?: number;
        groups?: { pages: number[]; oversample: number }[];
      };
      const total = prepared.pages;

      /*
        Uma passada por grupo de páginas com a mesma ampliação. Com um grupo só (o livro de páginas
        iguais, o caso comum) é uma passada sem `--pages`, como sempre foi. Com mais, cada passada
        lê só as páginas dela e passa adiante o PDF da anterior; as páginas de fora ficam como estão.
      */
      const groups = prepared.groups ?? [];
      const wholeBook: OcrPass[] =
        groups.length > 1
          ? groups.map((group) => ({ pages: group.pages, oversample: group.oversample }))
          : [{ pages: null, oversample: prepared.oversample ?? OVERSAMPLE_DPI }];
      // Sem a autopausa, uma passada por grupo, como sempre. Com ela, passadas curtas.
      const passes = input.beforeStep ? splitPasses(wholeBook, total, this.config.pausePassPages ?? this.jobs() * PAUSE_ROUNDS_PER_PASS) : wholeBook;

      input.onStage("RECOGNIZING");
      input.onProgress(0, total);
      const done = new Set<number>();
      let current = prepped;
      for (const [index, pass] of passes.entries()) {
        await beforeStep();
        const target = index === passes.length - 1 ? output : path.join(dir, `pass-${index}.pdf`);
        const ocr = await run(
          "ocrmypdf",
          [
            "--skip-text",
            "--oversample",
            String(Math.max(OVERSAMPLE_DPI, pass.oversample)),
            ...(pass.pages === null ? [] : ["--pages", pageSpec(pass.pages)]),
            "-l",
            input.languages,
            "-j",
            String(this.jobs()),
            "--optimize",
            "0",
            "--output-type",
            "pdf",
            "--tesseract-timeout",
            String(TESSERACT_TIMEOUT_S),
            "-v",
            "1",
            current,
            target,
          ],
          this.env(),
          input.signal,
          (line) => {
            const page = pageDoneIn(line);
            if (page !== null && !done.has(page)) {
              done.add(page);
              input.onProgress(Math.min(done.size, total), total);
            }
          },
        );
        if (ocr.code !== 0) throw new OcrFailedError(`O ocrmypdf falhou (código ${ocr.code}): ${ocr.tail}`);
        // A passada anterior é uma cópia do livro inteiro: com várias passadas, não se acumulam.
        if (current !== prepped) await rm(current, { force: true });
        current = target;
      }

      input.onStage("VERIFYING");
      await beforeStep();
      const verified = await run(
        "python3",
        [script, "verify", original, output, JSON.stringify(prepared.imagePages)],
        this.env(),
        input.signal,
      );
      if (verified.code !== 0) {
        throw new OcrFailedError(`O PDF reconhecido foi recusado — ${verified.tail}`);
      }
      const result = JSON.parse(verified.stdout) as { pages: number; recognized: number };
      input.onProgress(total, total);

      return {
        pdf: new Uint8Array(await readFile(output)),
        pages: result.pages,
        recognizedPages: result.recognized,
        engine: availability.engine ?? "ocrmypdf",
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private jobs(): number {
    return this.config.jobs ?? Math.max(1, Math.min(MAX_JOBS, Math.floor(availableParallelism() / 2)));
  }

  private env(): NodeJS.ProcessEnv {
    return this.config.tessdataDir === null
      ? this.config.baseEnv
      : { ...this.config.baseEnv, TESSDATA_PREFIX: this.config.tessdataDir };
  }
}

const unavailable = (reason: string): OcrAvailability => ({ ok: false, reason, engine: null });

/** O que a sonda viu, para a mensagem dizer por que falhou e não só o que instalar. */
const detail = (probe: Captured): string => {
  const said = probe.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300);
  return said === "" ? "" : ` (${said})`;
};
const firstLine = (text: string): string => text.split("\n")[0]?.trim() ?? "";

interface Captured {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** Uma sonda curta: o comando existe e termina bem? */
function capture(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<Captured> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout, stderr });
    });
  });
}

/** O que dizer de uma falha: as linhas que falam de erro, ou, sem elas, o fim do que ele escreveu. */
function relevant(lines: readonly string[]): string {
  const errors = lines.filter((line) => /error|exception|invalid|failed|verify:/i.test(line));
  return (errors.length > 0 ? errors.slice(-6) : lines.slice(-8)).join("\n").trim();
}

interface Finished {
  readonly code: number;
  readonly stdout: string;
  readonly tail: string;
}

/**
 * Roda até o fim, linha a linha no stderr, e mata o grupo inteiro se o sinal disparar.
 *
 * `detached` põe o filho num grupo próprio, e `process.kill(-pid)` o alcança com tudo o que ele
 * abriu.
 */
function run(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onLine?: (line: string) => void,
): Promise<Finished> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new OcrCancelledError());
      return;
    }

    const child = spawn(command, [...args], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const tail: string[] = [];
    let pending = "";

    const kill = (name: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, name);
      } catch {
        // O grupo já acabou.
      }
    };
    const onAbort = () => {
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 3_000).unref();
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const feed = (text: string) => {
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        tail.push(line);
        if (tail.length > TAIL_LINES) tail.shift();
        onLine?.(line);
      }
    };

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => feed(chunk.toString()));
    child.on("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(new OcrFailedError(`Não deu para executar ${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (pending) {
        tail.push(pending);
        onLine?.(pending);
      }
      if (signal.aborted) {
        reject(new OcrCancelledError());
        return;
      }
      resolve({ code: code ?? -1, stdout, tail: relevant(tail) });
    });
  });
}
