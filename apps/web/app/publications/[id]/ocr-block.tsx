"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { ocrApi, type OcrStatusView } from "@modules/ocr/ui/ocr-client";
import { ApiError } from "@/shared/http/api-client";
import { Banner, Button } from "@/design-system";
import { formatarTamanho } from "@/shared/format/bytes";

/**
 * "Reconhecer texto (OCR)" na página do livro — o PDF de páginas só imagem ganha uma versão
 * pesquisável, e ela passa a ser o PDF fonte. O de antes fica guardado como "PDF digitalizado".
 *
 * O trabalho roda no servidor, fora da requisição (como o scan): a tela só pergunta como está,
 * a cada 1,5 s enquanto houver trabalho, e recarrega a página quando ele termina para a fonte
 * nova aparecer.
 */

const POLL_MS = 1_500;
const ACTIVE = new Set(["PREPARING", "RECOGNIZING", "SAVING"]);

const STACK = { marginTop: "var(--space-4)", display: "grid", gap: "var(--space-2)" } as const;
const MUTED = { color: "var(--text-muted)", fontSize: "var(--text-body-sm)" } as const;

export function OcrBlock({ bookId, initial }: { readonly bookId: string; readonly initial: OcrStatusView }) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const wasActive = useRef(initial.job !== null && ACTIVE.has(initial.job.state));

  const active = status.job !== null && ACTIVE.has(status.job.state);

  const refresh = useCallback(async () => {
    try {
      setStatus(await ocrApi.status(bookId));
    } catch {
      // Falha de rede passageira: a próxima volta tenta de novo.
    }
  }, [bookId]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  // Terminou enquanto a tela estava aberta: a fonte do livro mudou, e a página do servidor precisa disso.
  useEffect(() => {
    if (wasActive.current && !active && status.job?.state === "DONE") router.refresh();
    wasActive.current = active;
  }, [active, status.job?.state, router]);

  const act = async (what: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setErro(null);
    try {
      await what();
      await refresh();
      router.refresh();
    } catch (error) {
      setErro(error instanceof ApiError ? error.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  if (status.source === null) return null;

  const job = status.job;
  const percent = job && job.pagesTotal > 0 ? Math.round((job.pagesDone / job.pagesTotal) * 100) : 0;
  const hint = status.scannedPages !== null && status.scannedPages > 0;

  return (
    <section style={STACK} aria-label="Reconhecer texto (OCR)" data-testid="ocr-block">
      <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
        Texto do PDF (OCR)
      </div>

      {erro && (
        <Banner tone="danger" title="Não deu" onDismiss={() => setErro(null)}>
          {erro}
        </Banner>
      )}

      {!status.engine.available && (
        <Banner tone="warn" title="OCR indisponível nesta máquina">
          {status.engine.reason}
        </Banner>
      )}

      {active && job && (
        <div className="lbb-source-progress" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
          <div className="lbb-source-bar">
            <span className="lbb-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${percent}%` }} />
            </span>
            <span className="lbb-source-size">{percent}%</span>
          </div>
          {job.pausedReason !== null && (
            <Banner tone="warn" title="Reconhecimento em pausa">
              {job.pausedReason.charAt(0).toUpperCase()}
              {job.pausedReason.slice(1)}. Volta sozinho quando a máquina esfriar; o que já foi reconhecido está guardado.
            </Banner>
          )}
          <span style={MUTED}>
            {job.state === "PREPARING" && "Preparando o PDF…"}
            {job.state === "RECOGNIZING" &&
              `Reconhecendo o texto — página ${job.pagesDone} de ${job.pagesTotal} (${job.languages})`}
            {job.state === "SAVING" && "Guardando a versão pesquisável…"}
          </span>
          {job.state !== "SAVING" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void act(() => ocrApi.cancel(bookId), "Não deu para cancelar.")}
            >
              Cancelar
            </Button>
          )}
        </div>
      )}

      {!active && job?.state === "FAILED" && (
        <Banner tone="danger" title="O reconhecimento falhou">
          {job.error} O PDF fonte do livro continua o mesmo.
        </Banner>
      )}
      {!active && job?.state === "CANCELLED" && (
        <Banner tone="info" title="Reconhecimento cancelado">
          O PDF fonte do livro continua o mesmo.
        </Banner>
      )}
      {!active && job?.state === "DONE" && (
        <Banner tone="ok" title="Texto reconhecido">
          O PDF fonte agora é a versão pesquisável. A captura já lê o texto dela.
        </Banner>
      )}

      {!active && (
        <>
          {status.source.recognized ? (
            <span style={MUTED}>
              O PDF fonte já é uma versão pesquisável (reconhecida em {status.languages}).
            </span>
          ) : hint ? (
            <Banner tone="info" title="Há páginas sem texto">
              A última varredura achou {status.scannedPages}{" "}
              {status.scannedPages === 1 ? "página" : "páginas"} sem camada de texto: a captura não tem o
              que ler nelas. Reconhecer o texto resolve.
            </Banner>
          ) : (
            <span style={MUTED}>
              Para livro digitalizado (páginas só imagem) ou com texto ruim: gera uma versão pesquisável
              do PDF, com a mesma imagem.
            </span>
          )}

          <Button
            variant={hint && !status.source.recognized ? "primary" : "secondary"}
            size="sm"
            icon="scan-text"
            loading={busy}
            disabled={!status.engine.available}
            style={{ width: "100%" }}
            onClick={() => void act(() => ocrApi.start(bookId), "Não deu para começar o reconhecimento.")}
          >
            {status.source.recognized ? "Reconhecer de novo" : "Reconhecer texto (OCR)"}
          </Button>
          <span style={MUTED}>
            Idioma: {status.languages}. Um livro grande leva alguns minutos, e o PDF fonte só troca no
            fim, com sucesso.
          </span>
        </>
      )}

      {status.original && (
        <div className="lbb-source-progress">
          <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
            PDF digitalizado
          </div>
          <div className="lbb-source-name">{status.original.filename}</div>
          <div className="lbb-source-size">
            {formatarTamanho(status.original.sizeBytes)} · guardado no acervo, de antes do OCR
          </div>
          {!active && (
            <Button
              size="sm"
              variant="ghost"
              icon="history"
              disabled={busy}
              onClick={() => void act(() => ocrApi.restore(bookId), "Não deu para voltar ao original.")}
            >
              Voltar ao PDF digitalizado
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
