/**
 * Placar da calibração (ADR 0018/0027): o relatório da Conferência (`--relatorio`) contra as células com
 * gabarito de uma rodada do Math Derive (`rodadas/rNN/resultados.json`, só leitura), casadas pela chave.
 *
 *     bun run scripts/placar-calibracao.ts <referencia.json> <relatorio.json> [--capitulo N]
 *
 * Acerto é célula com gabarito na referência que a Conferência achou com veredito `ok`. As que faltam e as
 * que sobram saem à parte. A chave é posicional dentro do item, então `formulaDiferente` acusa o acerto
 * cuja fórmula não é a da referência (espaços à parte): pode ser outra escrita ou célula deslocada.
 */
import { readFile } from "node:fs/promises";

export interface ReferenceCell {
  readonly chave: string;
  readonly unicode: string;
  readonly esperado: unknown;
}

export interface RunCell {
  readonly chave: string;
  readonly unicode: string | null;
  /** O `esperado` como o relatório o grava: JSON em texto. */
  readonly esperado: string | null;
  readonly verdict: string | null;
  readonly output: string | null;
}

export interface Miss {
  readonly chave: string;
  readonly veredito: string;
  readonly referencia: string;
  readonly feito: string;
  readonly esperadoReferencia: string;
  readonly esperado: string;
  readonly saida: string;
}

export interface Score {
  readonly comGabarito: number;
  readonly acertos: number;
  readonly faltando: readonly string[];
  readonly aMais: readonly string[];
  readonly porVeredito: Readonly<Record<string, number>>;
  readonly erros: readonly Miss[];
  readonly formulaDiferente: readonly string[];
  readonly gabaritoDiferente: readonly string[];
}

const squeeze = (text: string): string => text.normalize("NFC").replace(/\s+/g, "");

/** `{tipo, valor}` comparável: o `latex` do esperado não conta. */
function expectedKey(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const value = (typeof raw === "string" ? JSON.parse(raw) : raw) as { tipo?: string; valor?: string };
  return `${value.tipo ?? ""}:${squeeze(value.valor ?? "")}`;
}

export function scoreCalibration(reference: readonly ReferenceCell[], run: readonly RunCell[]): Score {
  const byKey = new Map(run.map((cell) => [cell.chave, cell]));
  const graded = reference.filter((cell) => cell.esperado !== null && cell.esperado !== undefined);
  const known = new Set(reference.map((cell) => cell.chave));
  const faltando: string[] = [];
  const erros: Miss[] = [];
  const porVeredito: Record<string, number> = {};
  const formulaDiferente: string[] = [];
  const gabaritoDiferente: string[] = [];
  let acertos = 0;
  for (const ref of graded) {
    const found = byKey.get(ref.chave);
    if (found === undefined) {
      faltando.push(ref.chave);
      continue;
    }
    const veredito = found.verdict ?? "sem_veredito";
    porVeredito[veredito] = (porVeredito[veredito] ?? 0) + 1;
    if (veredito === "ok") {
      acertos += 1;
      if (squeeze(found.unicode ?? "") !== squeeze(ref.unicode)) formulaDiferente.push(ref.chave);
      if (expectedKey(found.esperado) !== expectedKey(ref.esperado)) gabaritoDiferente.push(ref.chave);
    } else {
      erros.push({
        chave: ref.chave,
        veredito,
        referencia: ref.unicode,
        feito: found.unicode ?? "",
        esperadoReferencia: expectedKey(ref.esperado),
        esperado: expectedKey(found.esperado),
        saida: found.output ?? "",
      });
    }
  }
  return {
    comGabarito: graded.length,
    acertos,
    faltando,
    aMais: run.filter((cell) => !known.has(cell.chave)).map((cell) => cell.chave),
    porVeredito,
    erros,
    formulaDiferente,
    gabaritoDiferente,
  };
}

async function main(args: readonly string[]): Promise<void> {
  const chapterAt = args.indexOf("--capitulo");
  const chapter = Number(chapterAt >= 0 ? args[chapterAt + 1] : "1");
  const [referencePath, reportPath] = args.filter((_, i) => chapterAt < 0 || (i !== chapterAt && i !== chapterAt + 1));
  if (!referencePath || !reportPath) throw new Error("Uso: placar-calibracao.ts <referencia.json> <relatorio.json> [--capitulo N]");
  const prefix = `cap${String(chapter).padStart(2, "0")}-`;
  const reference = (JSON.parse(await readFile(referencePath, "utf8")) as ReferenceCell[]).filter((c) => c.chave.startsWith(prefix));
  const report = JSON.parse(await readFile(reportPath, "utf8")) as { details: RunCell[] };
  console.log(JSON.stringify(scoreCalibration(reference, report.details), null, 1));
}

if (process.argv[1]?.endsWith("placar-calibracao.ts")) await main(process.argv.slice(2));
