"use client";

import { useState } from "react";

import { Badge, Banner, Button, injectCss, Modal } from "@/design-system";
import type { Diagnostics, Health, SectionStatus } from "@modules/diagnostics/domain/diagnostics";

/**
 * A tela que responde "o que está no ar, e o que não está?".
 *
 * Três estados, não dois. **Não configurado** e **fora do ar** parecem a mesma coisa num
 * indicador binário, e mandam a pessoa procurar em lugares opostos: o primeiro se resolve
 * editando `.env.local`, o segundo subindo um processo.
 *
 * Ver spec §25 · issue #119.
 */

const CSS = `
.lbb-diag{display:grid;gap:var(--space-4);padding:var(--space-6);max-width:64rem;margin:0 auto}
.lbb-diag-card{border:1px solid var(--border-default);border-radius:var(--radius-md);background:var(--surface);overflow:hidden}
.lbb-diag-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border-subtle)}
.lbb-diag-title{font-weight:var(--weight-medium)}
.lbb-diag-summary{flex:1;min-width:0;color:var(--text-secondary);font-size:var(--text-body-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbb-diag-rows{display:grid;grid-template-columns:14rem 1fr;gap:1px;background:var(--border-subtle)}
.lbb-diag-key,.lbb-diag-val{padding:6px 12px;background:var(--surface);font-size:var(--text-body-sm)}
.lbb-diag-key{font-family:var(--font-mono);font-size:var(--text-micro);color:var(--text-secondary)}
.lbb-diag-val{font-family:var(--font-mono);word-break:break-all}
.lbb-diag-actions{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-top:1px solid var(--border-subtle)}
`;

const TONES: Readonly<Record<Health, "ok" | "danger" | "neutral">> = {
  ok: "ok",
  off: "danger",
  unconfigured: "neutral",
};

const LABELS: Readonly<Record<Health, string>> = {
  ok: "no ar",
  off: "fora do ar",
  unconfigured: "não configurado",
};

export interface DiagnosticsViewProps {
  readonly diagnostics: Diagnostics;
  readonly workspaces: readonly { readonly id: string; readonly name: string }[];
}

export function DiagnosticsView({ diagnostics, workspaces }: DiagnosticsViewProps) {
  injectCss("lbb-diag-css", CSS);

  const [aiTest, setAiTest] = useState<{ ok: boolean; message: string } | null>(null);
  /** O que o dry-run encontrou, esperando um sim. `null` quando não há import pendente. */
  const [pending, setPending] = useState<{
    file: File;
    publications: number;
    questions: number;
    assets: number;
    collisions: number;
  } | null>(null);
  const [testing, setTesting] = useState(false);
  const [importReport, setImportReport] = useState<string | null>(null);

  const testAi = async () => {
    setTesting(true);
    setAiTest(null);
    try {
      const response = await fetch("/api/ai/test", { method: "POST" });
      const payload = (await response.json()) as { ok?: boolean; message?: string };
      setAiTest({ ok: payload.ok === true, message: payload.message ?? "Sem resposta." });
    } catch {
      setAiTest({ ok: false, message: "Não deu para falar com o servidor." });
    } finally {
      setTesting(false);
    }
  };

  const importArchive = async (file: File) => {
    setImportReport("lendo…");
    try {
      // Dry-run primeiro, **sempre**: ver o que entraria antes de gravar é o ponto inteiro de ter
      // um formato de intercâmbio em vez de um dump.
      const dry = await fetch("/api/workspaces/import?dryRun=1", {
        method: "POST",
        body: file,
      });
      const preview = (await dry.json()) as {
        wouldCreate?: Record<string, number>;
        collisions?: unknown[];
        message?: string;
      };

      if (!dry.ok) {
        setImportReport(preview.message ?? "Arquivo recusado.");
        return;
      }

      const counts = preview.wouldCreate ?? {};

      /**
       * A confirmação vira `Modal`, e não `confirm()` (#189).
       *
       * O diálogo nativo é o único gesto do produto que o **navegador pode desligar**: marcada a
       * caixa "impedir esta página de criar diálogos", ele passa a devolver `false` sem aparecer.
       * O import silenciosamente deixaria de acontecer, e a tela diria "cancelado" sobre algo que
       * ninguém cancelou.
       *
       * E é a mesma convenção que a exclusão da árvore já segue: confirmação em `Modal`, sem
       * descarte por clique fora — o "não" precisa ser explícito.
       */
      setPending({
        file,
        publications: counts["publications"] ?? 0,
        questions: counts["questions"] ?? 0,
        assets: counts["assets"] ?? 0,
        collisions: preview.collisions?.length ?? 0,
      });
      setImportReport(null);
    } catch {
      setImportReport("Não deu para falar com o servidor.");
    }
  };

  /** Cancelar diz que **nada foi gravado** — o dry-run já tinha acontecido, e isso confunde. */
  const cancelImport = () => {
    setPending(null);
    setImportReport("Cancelado — nada foi gravado.");
  };

  /** A segunda etapa: só acontece depois de alguém dizer sim ao que o dry-run mostrou. */
  const confirmImport = async () => {
    if (pending === null) return;

    const { file, collisions } = pending;
    setPending(null);
    setImportReport("importando…");

    try {
      // Quem confirmou viu as colisões: o aceite vai junto, e o servidor recusa gravar sem ele
      // (#270). Sem colisão no dry-run, não há o que aceitar — e uma que surja entre o dry-run e
      // este POST volta como 409, em vez de passar sem ninguém ter visto.
      const real = await fetch(
        `/api/workspaces/import${collisions > 0 ? "?acceptCollisions=1" : ""}`,
        { method: "POST", body: file },
      );
      const done = (await real.json()) as { report?: Record<string, number>; message?: string };

      setImportReport(
        real.ok
          ? `Importado: ${done.report?.["questions"] ?? 0} questão(ões) numa biblioteca nova.`
          : (done.message ?? "Falhou."),
      );
    } catch {
      setImportReport("Não deu para falar com o servidor.");
    }
  };

  return (
    /**
     * `main` e não `div` (#189).
     *
     * Era a **única** página do produto sem marca de região: a inicial, as avaliações, a ingestão e
     * o workbench já têm a sua. Sem ela, quem navega por leitor de tela não tem como pular para o
     * conteúdo — e é justamente esta a página aonde se vai quando algo não está funcionando.
     */
    <main className="lbb-diag">
      <h1 style={{ fontFamily: "var(--font-display)", fontSize: "var(--text-display)" }}>
        Diagnóstico do app
      </h1>

      <Card title="Aplicativo" status={diagnostics.app} />
      <Card title="Banco" status={diagnostics.database} />
      <Card title="Storage" status={diagnostics.storage} />
      <Card title="Render" status={diagnostics.renderer} />
      <Card title="Cache de render" status={diagnostics.renderCache} />

      <Card title="IA" status={diagnostics.ai}>
        {aiTest !== null && (
          <div style={{ padding: "0 12px 10px" }}>
            <Banner tone={aiTest.ok ? "ok" : "danger"} title="Teste de conexão">
              {aiTest.message}
            </Banner>
          </div>
        )}
        <div className="lbb-diag-actions">
          <Button size="sm" variant="secondary" loading={testing} onClick={() => void testAi()}>
            Testar conexão
          </Button>
        </div>
      </Card>

      <Card title="Temperatura (autopausa)" status={diagnostics.thermal} />
      <Card title="Backup" status={diagnostics.backup} />

      <div className="lbb-diag-card">
        <div className="lbb-diag-head">
          <span className="lbb-diag-title">Portabilidade</span>
          <span className="lbb-diag-summary">
            Exportar leva uma biblioteca inteira num `.lbb`; importar cria uma biblioteca nova
          </span>
        </div>

        {importReport !== null && (
          <div style={{ padding: "10px 12px 0" }}>
            <Banner tone="info" title="Importação">
              {importReport}
            </Banner>
          </div>
        )}

        <div className="lbb-diag-actions">
          {workspaces.map((workspace) => (
            // `<a download>` e não um botão com `window.location`: baixar um arquivo **é** seguir
            // um link, e o `router` do Next tentaria renderizar a resposta como página. De
            // quebra, o leitor de tela anuncia "link" em vez de "botão", que é o que acontece.
            <a
              key={workspace.id}
              className="lbb-btn"
              data-variant="secondary"
              data-size="sm"
              style={{ textDecoration: "none" }}
              href={`/api/workspaces/export?workspaceId=${workspace.id}`}
              download
            >
              Exportar {workspace.name}
            </a>
          ))}

          <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: "var(--text-body-sm)" }}>Importar `.lbb`</span>
            <input
              type="file"
              accept=".lbb,application/zip"
              aria-label="Arquivo .lbb para importar"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importArchive(file);
              }}
            />
          </label>
        </div>
      </div>
      <Modal
        open={pending !== null}
        onClose={cancelImport}
        title="Importar como uma biblioteca nova?"
        // Sem descarte por clique fora: importar cria um acervo inteiro, e o "não" precisa ser
        // explícito — a mesma regra da exclusão na árvore.
        closeOnScrim={false}
        footer={
          <>
            <Button variant="ghost" onClick={cancelImport}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={() => void confirmImport()}>
              Importar
            </Button>
          </>
        }
      >
        <p>
          O arquivo traria <strong>{pending?.publications ?? 0}</strong> livro(s),{" "}
          <strong>{pending?.questions ?? 0}</strong> questão(ões) e{" "}
          <strong>{pending?.assets ?? 0}</strong> asset(s).
        </p>
        {(pending?.collisions ?? 0) > 0 && (
          <Banner tone="warn" title={`${pending?.collisions} colisão(ões) de identidade`}>
            Nada é sobrescrito: a importação cria uma biblioteca <strong>nova</strong>, e as
            colisões vão para o relatório.
          </Banner>
        )}
        <p style={{ color: "var(--text-secondary)", fontSize: "var(--text-body-sm)" }}>
          Isto é o que o <strong>dry-run</strong> encontrou. Nada foi gravado ainda.
        </p>
      </Modal>
    </main>
  );
}

function Card({
  title,
  status,
  children,
}: {
  readonly title: string;
  readonly status: SectionStatus;
  readonly children?: React.ReactNode;
}) {
  return (
    <div className="lbb-diag-card">
      <div className="lbb-diag-head">
        <span className="lbb-diag-title">{title}</span>
        {/* O estado vai no texto do badge, não só na cor: "fora do ar" e "não configurado" em
            vermelho e cinza seriam indistinguíveis para quem não distingue as duas cores. */}
        <Badge tone={TONES[status.health]}>{LABELS[status.health]}</Badge>
        <span className="lbb-diag-summary">{status.summary}</span>
      </div>

      {status.details.length > 0 && (
        <div className="lbb-diag-rows">
          {status.details.map((detail) => (
            <div key={detail.label} style={{ display: "contents" }}>
              <div className="lbb-diag-key">{detail.label}</div>
              <div className="lbb-diag-val">{detail.value}</div>
            </div>
          ))}
        </div>
      )}

      {children}
    </div>
  );
}
