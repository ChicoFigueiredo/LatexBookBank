import { createHash } from "node:crypto";

import type { NotebookEntry } from "./chapter-notebook";
import type { EngineProfile } from "./engine";

/**
 * O arquivo `.ipynb` do Math Derive (ADR 0010 dele), formato 1. Com o motor, o notebook é o que ele
 * devolve (com `ast`, passos e Saídas). Sem o motor, o esqueleto daqui: as mesmas células, com o
 * mesmo kernel e `metadata.math_derive`, sem Saída e com o estado `pending`, que o app recalcula.
 */

export interface NotebookCell {
  readonly cell_type: "markdown" | "code";
  readonly id: string;
  readonly metadata: Record<string, unknown>;
  readonly source: readonly string[];
  readonly execution_count?: number;
  readonly outputs?: readonly unknown[];
}

export interface Ipynb {
  readonly cells: readonly NotebookCell[];
  readonly metadata: Record<string, unknown> & { math_derive: Record<string, unknown> };
  readonly nbformat: 4;
  readonly nbformat_minor: 5;
}

const SCHEMA_VERSION = "1.0";
const MATH_DERIVE = "math-derive";

/** O contexto padrão de uma célula, como o motor o grava. */
const DEFAULT_CONTEXT = {
  branch: "principal",
  branch_origin: "notebook",
  domain: "real",
  domain_origin: "notebook",
  hypotheses: {},
  hypotheses_origin: "notebook",
  policy: "auto",
  policy_origin: "notebook",
  reading_decided: false,
  real_sets: false,
  real_sets_origin: "notebook",
};

/** A impressão digital da fonte (FNV-1a de 64 bits), como no `ipynb.rs` do Math Derive. */
export function sourceHash(profile: string, source: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const part of ["calc", '"natural"', profile, source]) {
    for (const byte of [...Buffer.from(part, "utf8"), 0]) {
      hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
    }
  }
  return hash.toString(16).padStart(16, "0");
}

/** Linhas do nbformat: cada uma com o `\n`, menos a última. */
const lines = (text: string): string[] => text.split(/(?<=\n)/);

const cellId = (chave: string): string => createHash("sha256").update(chave, "utf8").digest("hex").slice(0, 12);

export function skeletonNotebook(entries: readonly NotebookEntry[], profile: EngineProfile): Ipynb {
  let number = 0;
  const cells = entries
    .filter((e) => !e.recusada)
    .map((entry): NotebookCell => {
      const source = entry.tipo === "figura" ? "" : (entry.fonte ?? "");
      const base = { id: cellId(entry.chave), source: lines(source) };
      if (entry.tipo === "texto") return { cell_type: "markdown", metadata: {}, ...base };
      number += 1;
      return {
        cell_type: "code",
        execution_count: number,
        outputs: [],
        ...base,
        metadata: {
          math_derive: {
            ast: null,
            context: DEFAULT_CONTEXT,
            dialect: "natural",
            kind: "calc",
            number,
            profile,
            refs: [],
            schema_version: SCHEMA_VERSION,
            source_hash: sourceHash(profile, source),
            state: { kind: "pending" },
          },
        },
      };
    });
  return {
    cells,
    metadata: {
      kernelspec: { display_name: "Math-Derive", language: MATH_DERIVE, name: MATH_DERIVE },
      language_info: { file_extension: ".mdr", mimetype: "text/x-math-derive", name: MATH_DERIVE },
      math_derive: { next_number: number + 1, profile, schema_version: SCHEMA_VERSION },
    },
    nbformat: 4,
    nbformat_minor: 5,
  };
}

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sortKeys(record[key])]));
};

/** A serialização canônica do Math Derive: `indent=1`, chaves em ordem. */
export const serializeNotebook = (notebook: Ipynb): string => `${JSON.stringify(sortKeys(notebook), null, 1)}\n`;

/**
 * O notebook do motor pronto para gravar: o `acervo_id` do notebook que o repositório já tem é do
 * Acervo de Células, e não se perde.
 */
export function keepAcervoId(engineText: string, previousText: string | null): string {
  if (previousText === null) return engineText;
  const id = (JSON.parse(previousText) as Ipynb).metadata.math_derive?.["acervo_id"];
  if (id === undefined) return engineText;
  const notebook = JSON.parse(engineText) as Ipynb;
  return serializeNotebook({
    ...notebook,
    metadata: { ...notebook.metadata, math_derive: { ...notebook.metadata.math_derive, acervo_id: id } },
  });
}
