import type { ConfirmOutcome, SaveInput } from "../application/act-on-panel";
import type { MarkOutcome } from "../application/mark-causes";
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
}

export function panelApi(publicationId: string, nodeId: string): PanelApi {
  const url = `/api/publications/${publicationId}/math-derive`;
  const post = <T>(body: Record<string, unknown>): Promise<T> =>
    call<T>(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, nodeId }),
    });
  return {
    load: () => call<PanelData>(`${url}?node=${encodeURIComponent(nodeId)}`),
    confirm: (by, keys) => post({ action: "confirm", by, keys }),
    mark: (by, request) => post({ action: "mark", by, ...request }),
    save: (by, cell) => post({ action: "save", by, cell }),
  };
}
