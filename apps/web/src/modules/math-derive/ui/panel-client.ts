import type { ConfirmOutcome, SaveInput } from "../application/act-on-panel";
import type { MarkOutcome } from "../application/mark-causes";
import type { ReconferOutcome } from "../application/reconfer-question";
import type { ChapterReviewData } from "../domain/chapter-review";
import type { EngineResult } from "../domain/engine";
import type { Cause } from "../domain/cause";
import type { PanelData } from "../domain/panel";

export interface MarkRequest {
  readonly keys: readonly string[];
  /** Sem causa: aceita a proposta de cada célula. */
  readonly cause?: Cause;
  readonly note?: string;
  readonly correctAnswer?: string;
  readonly confirmTextChanges?: boolean;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  if (!response.ok) throw new Error(body.message ?? `O servidor respondeu ${response.status}.`);
  return body as T;
}

export interface PanelApi {
  load(): Promise<PanelData>;
  confirm(by: string, keys: readonly string[]): Promise<ConfirmOutcome>;
  mark(by: string, request: MarkRequest): Promise<{ readonly outcomes: readonly MarkOutcome[] }>;
  save(by: string, cell: SaveInput): Promise<ConfirmOutcome>;
  reconfer(nodeId: string, results: readonly EngineResult[]): Promise<ReconferOutcome>;
}

const postJson = <T>(url: string, body: Record<string, unknown>): Promise<T> =>
  call<T>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export function panelApi(publicationId: string, nodeId: string): PanelApi {
  const url = `/api/publications/${publicationId}/math-derive`;
  const post = <T>(body: Record<string, unknown>): Promise<T> => postJson<T>(url, { ...body, nodeId });
  return {
    load: () => call<PanelData>(`${url}?node=${encodeURIComponent(nodeId)}`),
    confirm: (by, keys) => post({ action: "confirm", by, keys }),
    mark: (by, request) => post({ action: "mark", by, ...request }),
    save: (by, cell) => post({ action: "save", by, cell }),
    reconfer: (node, results) => postJson(url, { action: "reconfer", nodeId: node, results }),
  };
}

export interface ChapterApi {
  load(chapter: number | null): Promise<ChapterReviewData>;
  /** A questão com todas as células, para rodar de novo. */
  node(nodeId: string): Promise<PanelData>;
  crops(nodeId: string): Promise<readonly string[]>;
  confirm(chapter: number, by: string, keys: readonly string[]): Promise<ConfirmOutcome>;
  mark(chapter: number, by: string, request: MarkRequest): Promise<{ readonly outcomes: readonly MarkOutcome[] }>;
  reconfer(nodeId: string, results: readonly EngineResult[]): Promise<ReconferOutcome>;
}

export function chapterApi(publicationId: string): ChapterApi {
  const url = `/api/publications/${publicationId}/math-derive`;
  const at = (node: string): string => `?node=${encodeURIComponent(node)}`;
  return {
    load: (chapter) => call(`${url}/chapter${chapter === null ? "" : `?capitulo=${chapter}`}`),
    node: (nodeId) => call(`${url}${at(nodeId)}`),
    crops: async (nodeId) => (await call<{ images: string[] }>(`${url}/crops${at(nodeId)}`)).images,
    confirm: (chapter, by, keys) => postJson(`${url}/chapter`, { action: "confirm", chapter, by, keys }),
    mark: (chapter, by, request) => postJson(`${url}/chapter`, { action: "mark", chapter, by, ...request }),
    reconfer: (nodeId, results) => postJson(url, { action: "reconfer", nodeId, results }),
  };
}
