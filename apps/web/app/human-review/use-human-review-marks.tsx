"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ToastViewport, useToasts } from "@/design-system";
import {
  describeHumanReviewWait,
  type HumanReviewWait,
} from "@modules/publications/domain/human-review";

/**
 * Marcar e tirar a marca "Pronto Revisão Humana", com a tela já mostrando o resultado.
 *
 * A estante, a página do livro e a fila global fazem o mesmo gesto, e o gesto tem três exigências
 * que não cabem repetidas em três telas:
 *
 * - **Otimista.** A marca aparece (ou some) no clique, e não depois do ida e volta ao servidor. Se
 *   o pedido falha, a tela volta ao que era e um aviso diz que não deu — nunca um chip que mente.
 * - **Desfazer por 6 s.** O dono trabalha a fila clicando em "Parecer dado"; o clique errado não
 *   pode custar um menu e uma busca. Desfazer o "tirar" devolve a **data original** (o livro volta
 *   ao lugar dele na fila, não ao fim dela); desfazer o "marcar" simplesmente tira a marca.
 * - **Teclado.** O botão do aviso é alcançável por Tab, e `Ctrl+Z` desfaz o último aviso ainda de
 *   pé — fora de campo de texto, onde `Ctrl+Z` já tem dono.
 *
 * O estado otimista é uma **sobreposição** ao que o servidor mandou, e não uma cópia: ela só vale
 * enquanto o servidor ainda disser o que dizia no instante do clique. Quando o `router.refresh()`
 * traz a resposta nova, o servidor volta a mandar sozinho, sem efeito que apague a sobreposição.
 */

/** O texto do chip e dos botões, num lugar só — "mesma cor, mesmo texto" em todas as telas. */
export const HUMAN_REVIEW_CHIP = "Pronto Revisão Humana";

/** O instante em que o aviso some sozinho. */
const UNDO_MS = 6000;
const ERROR_MS = 8000;

/** Quem desfaz uma marca tirada devolve a data dela; quem marca de novo não manda corpo. */
type Change =
  | { readonly marked: true; readonly restoreAt?: string }
  | { readonly marked: false; readonly was: HumanReviewWait };

interface Overlay {
  /** O que a tela mostra: a espera nova, ou `null` para "sem marca". */
  readonly wait: HumanReviewWait | null;
  /** Se o servidor dizia "marcado" quando o clique aconteceu. A sobreposição só vale enquanto dizer. */
  readonly serverMarked: boolean;
}

export interface HumanReviewMarks {
  /** A marca de um livro como a tela deve mostrar agora — a sobreposição, ou o que o servidor mandou. */
  readonly waitOf: (id: string) => HumanReviewWait | null;
  readonly mark: (id: string, title: string) => void;
  readonly unmark: (id: string, title: string) => void;
  /** O viewport dos avisos: a tela o renderiza uma vez. */
  readonly viewport: ReactNode;
}

/**
 * @param source o que o servidor mandou, por livro (`null` sem marca). Livro fora do mapa é "sem
 *   marca" — o que vale na fila, de onde o livro some quando a marca sai.
 */
export function useHumanReviewMarks(
  source: ReadonlyMap<string, HumanReviewWait | null>,
): HumanReviewMarks {
  const router = useRouter();
  const toasts = useToasts();
  const [overlays, setOverlays] = useState<Readonly<Record<string, Overlay>>>({});

  // Os callbacks dos avisos vivem mais que o render que os criou: leem o servidor e a pilha de
  // avisos por ref, para que o "Desfazer" de seis segundos atrás veja o estado de agora.
  const sourceRef = useRef(source);
  const itemsRef = useRef(toasts.items);
  // O "Desfazer" chama `send` de dentro do próprio `send`: por ref, para a função não se citar.
  const sendRef = useRef<(id: string, title: string, change: Change) => Promise<void>>(null);

  const { push, dismiss } = toasts;

  const waitOf = useCallback(
    (id: string): HumanReviewWait | null => {
      const server = source.get(id) ?? null;
      const overlay = overlays[id];
      return overlay && (server !== null) === overlay.serverMarked ? overlay.wait : server;
    },
    [source, overlays],
  );

  const send = useCallback(
    async (id: string, title: string, change: Change): Promise<void> => {
      const serverMarked = (sourceRef.current.get(id) ?? null) !== null;
      const wait = change.marked
        ? describeHumanReviewWait(
            change.restoreAt ? new Date(change.restoreAt) : new Date(),
            new Date(),
          )
        : null;

      setOverlays((current) => ({ ...current, [id]: { wait, serverMarked } }));

      const undoable = (text: string, undo: () => void) => {
        let toastId = 0;
        toastId = push({
          tone: "ok",
          title: text,
          duration: UNDO_MS,
          action: {
            label: "Desfazer",
            onClick: () => {
              dismiss(toastId);
              undo();
            },
          },
        });
      };

      try {
        const response = await fetch(`/api/publications/${id}/human-review-ready`, {
          method: change.marked ? "PUT" : "DELETE",
          ...(change.marked && change.restoreAt
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ readyAt: change.restoreAt }),
              }
            : {}),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        // As telas de servidor (estante, página do livro, fila) só mostram a marca nova depois
        // disto; a sobreposição segura o intervalo.
        router.refresh();

        if (change.marked && wait) {
          undoable(`“${title}” está pronto para o seu parecer.`, () => {
            void sendRef.current?.(id, title, { marked: false, was: wait });
          });
        } else if (!change.marked) {
          undoable(`Marca de pronto tirada de “${title}”.`, () => {
            void sendRef.current?.(id, title, { marked: true, restoreAt: change.was.readyAt });
          });
        }
      } catch {
        // Volta ao que o servidor disse: o clique não aconteceu, e a tela não finge que sim.
        setOverlays((current) => {
          const { [id]: _descartada, ...resto } = current;
          return resto;
        });
        push({
          tone: "danger",
          title: `Não deu para ${change.marked ? "marcar" : "tirar a marca de"} “${title}”.`,
          description: "Nada mudou — o servidor não respondeu. Tente de novo.",
          duration: ERROR_MS,
        });
      }
    },
    [push, dismiss, router],
  );

  useLayoutEffect(() => {
    sourceRef.current = source;
    itemsRef.current = toasts.items;
    sendRef.current = send;
  });

  const mark = useCallback(
    (id: string, title: string) => void send(id, title, { marked: true }),
    [send],
  );

  const unmark = useCallback(
    (id: string, title: string) => {
      const was = waitOf(id);
      if (was) void send(id, title, { marked: false, was });
    },
    [send, waitOf],
  );

  // Ctrl+Z desfaz o aviso mais recente que ainda tem "Desfazer". Fora de campo de texto: ali o
  // atalho é do navegador, e desfazer a digitação não pode desfazer uma marca.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== "z") return;

      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;

      const last = [...itemsRef.current].reverse().find((item) => item.action);
      if (!last?.action) return;

      event.preventDefault();
      last.action.onClick();
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return {
    waitOf,
    mark,
    unmark,
    viewport: <ToastViewport controller={toasts} />,
  };
}
