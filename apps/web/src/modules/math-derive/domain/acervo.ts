import { createHash } from "node:crypto";

import type { Cause } from "./cause";
import type { Verdict } from "./engine";

/**
 * O pedido ao Acervo de Células do Math Derive (o registro central na VPS do dono; ADR 0025 do Math
 * Derive e seção 4.6 da proposta de integração). Aqui só a forma pura: como uma Célula do LBB vira a
 * célula do acervo, que `cell_id` ela leva, em que notebook ela cai e como o lote se divide. Nada de
 * rede, banco ou chave.
 */

/** O teto do pedido que o acervo aceita é 2 MB; o app divide antes, com folga. */
export const MAX_REQUEST_BYTES = 1_900_000;
/** Células por pedido do lote. */
export const BLOCK_SIZE = 200;

/** O que o banco guarda de uma célula de cálculo elegível ao envio (nível Conferida ou Confirmada). */
export interface AcervoCellSource {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly chave: string;
  readonly position: number;
  readonly entrada: string;
  readonly latex: string | null;
  readonly expectedJson: string | null;
  readonly verdict: Verdict | null;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly unicodeSeal: string | null;
  readonly latexSeal: string | null;
  readonly parity: boolean | null;
  readonly cause: Cause | null;
  readonly confirmedBy: string | null;
  readonly confirmedAt: Date | null;
  readonly conferredAt: Date | null;
  readonly engineVersion: string | null;
}

export interface AcervoCell {
  readonly cell_id: string;
  readonly origem: "latexbookbank";
  readonly posicao: number;
  readonly tipo: "calc";
  readonly entrada: string;
  readonly origem_ref: {
    readonly chave: string;
    readonly item: string;
    readonly publicacao: string;
    readonly no: string;
    /** `null` na Conferida (ninguém olhou); nunca string vazia. */
    readonly confirmado_por: string | null;
  };
  readonly metadados: Readonly<Record<string, unknown>>;
  readonly execucao: {
    readonly motor_versao: string;
    readonly estado: "ok" | "erro" | "sem_resposta";
    readonly confere: "bateu" | "falhou" | "sem_gabarito";
    readonly causa: string | null;
    readonly saida: Readonly<Record<string, unknown>>;
    readonly em?: string;
  };
  readonly em?: string;
}

export interface BuiltCell {
  readonly cellId: string;
  readonly chapter: number;
  readonly nodeId: string;
  readonly chave: string;
  readonly cell: AcervoCell;
  /** O hash do pedido da célula sem as datas: o que decide se há o que reenviar. */
  readonly hash: string;
}

export interface InvalidCell {
  readonly invalid: string;
  readonly chave: string;
  readonly nodeId: string;
}

/** `lbb-` + a chave com `#` trocado por `-`; só letras, dígitos, `.`, `-` e `_`. */
export function cellIdOf(chave: string): string | null {
  const id = `lbb-${chave.replace(/#/g, "-")}`;
  return /^[A-Za-z0-9._-]+$/.test(id) ? id : null;
}

/** O número do capítulo na chave (`cap01-s02.e3#1` é o 1); sem ele a célula não tem notebook. */
export function chapterOfChave(chave: string): number | null {
  const match = /^cap(\d+)-/.exec(chave);
  return match ? Number(match[1]) : null;
}

export const notebookSlug = (chapter: number): string => `cap${String(chapter).padStart(2, "0")}`;

const CAUSE_NAMES: Readonly<Record<Cause, string>> = {
  CAPTURA: "captura",
  ERRATA: "errata",
  TRANSCRICAO: "transcricao",
  MOTOR: "motor",
};

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** O item da chave: tudo antes do `#`. */
const itemOf = (chave: string): string => chave.split("#")[0] as string;

/** A célula do LBB no formato do acervo; `InvalidCell` quando ela não cabe (chave sem capítulo, `cell_id` ruim). */
export function buildAcervoCell(source: AcervoCellSource): BuiltCell | InvalidCell {
  const where = { chave: source.chave, nodeId: source.nodeId };
  const cellId = cellIdOf(source.chave);
  if (cellId === null) return { ...where, invalid: `chave ${JSON.stringify(source.chave)} não vira cell_id (só letras, dígitos, ".", "-" e "_")` };
  const chapter = chapterOfChave(source.chave);
  if (chapter === null) return { ...where, invalid: `chave ${JSON.stringify(source.chave)} sem capítulo (capNN-)` };

  const confirmedBy = source.confirmedBy?.trim() ? source.confirmedBy.trim() : null;
  const expected = parseJson(source.expectedJson);
  const output = source.unicodeOutput;
  const estado = output === null ? "sem_resposta" : /^(Erro|inválida)/.test(output) ? "erro" : "ok";
  const confere = source.verdict === "ok" ? "bateu" : source.verdict === "falhou" ? "falhou" : "sem_gabarito";
  const causa =
    source.cause !== null
      ? CAUSE_NAMES[source.cause]
      : source.verdict === "gabarito_suspeito" || source.verdict === "figura"
        ? source.verdict
        : null;

  // A data da conferência (Conferida) ou do aceite (Confirmada). Sem ela o acervo põe "agora".
  const when = confirmedBy !== null ? (source.confirmedAt ?? source.conferredAt) : source.conferredAt;
  const em = when ? { em: when.toISOString() } : {};

  const bare: AcervoCell = {
    cell_id: cellId,
    origem: "latexbookbank",
    posicao: source.position,
    tipo: "calc",
    entrada: source.entrada,
    origem_ref: {
      chave: source.chave,
      item: itemOf(source.chave),
      publicacao: source.publicationId,
      no: source.nodeId,
      confirmado_por: confirmedBy,
    },
    metadados: {
      ...(source.latex !== null ? { latex: source.latex } : {}),
      ...(expected !== null ? { gabarito: expected } : {}),
    },
    execucao: {
      motor_versao: source.engineVersion ?? "desconhecido",
      estado,
      confere,
      causa,
      saida: {
        saida_unicode: source.unicodeOutput,
        saida_latex: source.latexOutput,
        selo_unicode: source.unicodeSeal,
        selo_latex: source.latexSeal,
        paridade: source.parity,
      },
    },
  };
  const hash = createHash("sha256").update(JSON.stringify(bare), "utf8").digest("hex").slice(0, 32);
  const cell: AcervoCell = {
    ...bare,
    ...em,
    execucao: { ...bare.execucao, ...em },
  };
  return { cellId, chapter, nodeId: source.nodeId, chave: source.chave, cell, hash };
}

export const isInvalid = (value: BuiltCell | InvalidCell): value is InvalidCell => "invalid" in value;

// ─── Onde cada livro mora no acervo ─────────────────────────────────────────

/** A entrada de `livros/publicacoes.json` do Math Derive: `"fme/v01"` ou `{ pasta, perfil? }`. */
export interface PublicationMapping {
  readonly colecao: string;
  readonly grupo: string;
}

export type PublicationMap = ReadonlyMap<string, PublicationMapping>;

/** Lê o `publicacoes.json`; entrada que não tem `colecao/grupo` fica de fora (livro sem mapeamento). */
export function parsePublicationMap(text: string): PublicationMap {
  const json: unknown = JSON.parse(text);
  const table =
    typeof json === "object" && json !== null && "publicacoes" in json
      ? (json as { publicacoes: unknown }).publicacoes
      : null;
  const map = new Map<string, PublicationMapping>();
  if (typeof table !== "object" || table === null) return map;
  for (const [id, value] of Object.entries(table)) {
    const folder =
      typeof value === "string"
        ? value
        : typeof value === "object" && value !== null && typeof (value as { pasta?: unknown }).pasta === "string"
          ? (value as { pasta: string }).pasta
          : null;
    const parts = folder?.split("/").filter(Boolean) ?? [];
    if (parts.length === 2) map.set(id, { colecao: parts[0] as string, grupo: parts[1] as string });
  }
  return map;
}

const COLLECTION_NAMES: Readonly<Record<string, string>> = {
  fme: "Fundamentos da Matemática Elementar",
  baldor: "Baldor",
};
const BOOK_NAMES: Readonly<Record<string, string>> = { algebra: "Álgebra", aritmetica: "Aritmética" };

/** Os nomes que o `migrar.py` do Math Derive usa: o acervo cria a coleção e o livro com eles. */
export function bookName(mapping: PublicationMapping): string {
  if (mapping.colecao === "fme" && /^v\d+$/.test(mapping.grupo)) return `FME vol. ${Number(mapping.grupo.slice(1))}`;
  return BOOK_NAMES[mapping.grupo] ?? mapping.grupo;
}

export interface AcervoNotebook {
  readonly colecao: string;
  readonly colecao_nome: string;
  readonly grupo: string;
  readonly grupo_tipo: "livro";
  readonly grupo_nome: string;
  readonly slug: string;
  readonly titulo: string;
}

/** O notebook do capítulo: coleção e livro do `publicacoes.json`, slug `capNN`. */
export function notebookOf(mapping: PublicationMapping, chapter: number, chapterTitle: string | null): AcervoNotebook {
  const book = bookName(mapping);
  return {
    colecao: mapping.colecao,
    colecao_nome: COLLECTION_NAMES[mapping.colecao] ?? mapping.colecao,
    grupo: mapping.grupo,
    grupo_tipo: "livro",
    grupo_nome: book,
    slug: notebookSlug(chapter),
    titulo: `${book} — ${chapterTitle ?? `Cap. ${chapter}`}`,
  };
}

// ─── O pedido e a resposta ──────────────────────────────────────────────────

export interface AcervoRequest {
  readonly notebook: AcervoNotebook;
  readonly celulas: readonly AcervoCell[];
}

export interface AcervoCellResult {
  readonly cell_id: string;
  readonly versao: number;
  readonly versao_nova: boolean;
  readonly execucao: string | null;
}

export interface AcervoResponse {
  readonly notebook_id: string;
  readonly celulas: readonly AcervoCellResult[];
}

export const requestBytes = (request: AcervoRequest): number => new TextEncoder().encode(JSON.stringify(request)).length;

export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
