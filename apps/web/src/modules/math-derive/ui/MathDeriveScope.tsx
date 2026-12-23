"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import { Button, useStoredState } from "@/design-system";
import { FormulaPickContext } from "@modules/preview/ui/PreviewBlocks";

import type { MathEngine } from "../domain/engine";
import type { PanelData } from "../domain/panel";
import { MathDerivePopup, type PopupTarget } from "./MathDerivePopup";
import { panelApi, type MarkRequest, type PanelApi } from "./panel-client";
import { reconferMessage, rewriteQuestion, runCells, textRewrites } from "./run-reconfer";

/**
 * O Math Derive de um nó aberto: as células (lidas só quando alguém pede), o que a pessoa faz com
 * elas e o Pop-up. Quem está dentro ganha o clique na fórmula do preview.
 */
export interface MathDeriveState {
  readonly data: PanelData | null;
  readonly loadError: string | null;
  readonly engine: MathEngine;
  /** Quem confirma e marca: o Math Derive pede isso por resultado. Lembrado neste navegador. */
  readonly by: string;
  readonly setBy: (by: string) => void;
  readonly busy: boolean;
  /** O que a última ação disse. */
  readonly message: string | null;
  load(): void;
  confirm(keys: readonly string[]): Promise<void>;
  mark(request: MarkRequest): Promise<void>;
  save(cell: Parameters<PanelApi["save"]>[1]): Promise<void>;
  open(target: PopupTarget): void;
  /** A questão mudou depois da Conferência: roda as células de novo, sem IA. */
  reconfer(): Promise<void>;
}

const Context = createContext<MathDeriveState | null>(null);

export function useMathDerive(): MathDeriveState {
  const state = useContext(Context);
  if (state === null) throw new Error("fora do MathDeriveScope");
  return state;
}

export interface MathDeriveScopeProps {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly engine: MathEngine;
  /** A correção de captura reescreve a questão: a tela precisa reler. */
  readonly onTextChanged?: () => void;
  readonly children: ReactNode;
  /** Nos testes, um dublê. */
  readonly api?: PanelApi;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function MathDeriveScope({
  publicationId,
  nodeId,
  engine,
  onTextChanged,
  children,
  api,
}: MathDeriveScopeProps) {
  const client = useMemo(
    () => api ?? panelApi(publicationId, nodeId),
    [api, publicationId, nodeId],
  );
  const [data, setData] = useState<PanelData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [by, setBy] = useStoredState("lbb:math-derive:quem", "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [target, setTarget] = useState<PopupTarget | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await client.load());
      setLoadError(null);
    } catch (error) {
      setLoadError(messageOf(error));
    }
  }, [client]);
  const load = useCallback(() => void reload(), [reload]);

  const act = useCallback(
    async (work: () => Promise<string>) => {
      if (!by.trim()) {
        setMessage("Diga quem está confirmando ou marcando (o seu nome ou e-mail).");
        return;
      }
      setBusy(true);
      setMessage(null);
      try {
        setMessage(await work());
      } catch (error) {
        setMessage(messageOf(error));
      }
      await reload();
      setBusy(false);
    },
    [by, reload],
  );

  const confirmed = (result: {
    confirmed: number;
    notSent: number;
    errors: readonly string[];
  }): string =>
    [
      `${result.confirmed} Célula(s) Confirmada(s).`,
      ...(result.notSent > 0 ? [`${result.notSent} na fila do Acervo de Células.`] : []),
      ...result.errors,
    ].join(" ");

  const state = useMemo<MathDeriveState>(
    () => ({
      data,
      loadError,
      engine,
      by,
      setBy,
      busy,
      message,
      load,
      open: (next) => {
        setMessage(null);
        setTarget(next);
        load();
      },
      confirm: (keys) => act(async () => confirmed(await client.confirm(by.trim(), keys))),
      save: (cell) => act(async () => confirmed(await client.save(by.trim(), cell))),
      reconfer: async () => {
        setBusy(true);
        setMessage(null);
        try {
          if (data !== null) {
            const done = await client.reconfer(nodeId, await runCells(engine, data));
            setMessage(reconferMessage(done));
          }
        } catch (error) {
          setMessage(messageOf(error));
        }
        await reload();
        setBusy(false);
      },
      mark: (request) =>
        act(async () => {
          const rewrites = textRewrites(data?.cells ?? [], request);
          let confirmTextChanges = false;
          if (rewrites > 0) {
            confirmTextChanges = rewriteQuestion(rewrites);
            if (!confirmTextChanges) return "Nada foi marcado.";
          }
          const { outcomes } = await client.mark(by.trim(), { ...request, confirmTextChanges });
          if (confirmTextChanges && outcomes.some((o) => o.marked)) onTextChanged?.();
          return [
            `${outcomes.filter((o) => o.marked).length} de ${outcomes.length} marcada(s).`,
            ...outcomes.map((o) => `${o.chave}: ${o.message}.`),
          ].join(" ");
        }),
    }),
    [data, loadError, engine, by, setBy, busy, message, load, act, client, onTextChanged, nodeId, reload],
  );

  const openFormula = useCallback(
    (latex: string) => {
      setMessage(null);
      setTarget({ formula: latex });
      load();
    },
    [load],
  );

  return (
    <Context.Provider value={state}>
      <FormulaPickContext.Provider value={openFormula}>{children}</FormulaPickContext.Provider>
      {target !== null && <MathDerivePopup target={target} onClose={() => setTarget(null)} />}
    </Context.Provider>
  );
}

/**
 * O caminho até o Pop-up onde a fórmula não é clicável (o PDF compilado) ou está fora da vista: a
 * lista das fórmulas do LaTeX.
 */
export function FormulasButton({ formulas }: { readonly formulas: readonly string[] }) {
  const { open } = useMathDerive();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={formulas.length === 0}
      onClick={() => open({ formulas })}
    >
      Fórmulas ({formulas.length})
    </Button>
  );
}
