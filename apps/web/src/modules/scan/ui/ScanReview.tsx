"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge, Banner, Button, Checkbox, Select, Segmented, injectCss } from "@/design-system";
import type { ScanKind } from "@modules/scan/domain/proposal";
import type { ReviewOperation } from "@modules/scan/domain/review";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { isInProgress } from "@modules/scan/domain/scan-run";
import { structureTally } from "@modules/scan/domain/structure-verdict";
import {
  countsByState,
  cycleRegion,
  FILTER_LABELS,
  filterWithAncestors,
  flattenTree,
  KIND_LABELS,
  overlaysForPage,
  type ViewFilter,
} from "@modules/scan/domain/review-view";

import { RemoveImportDialog } from "./RemoveImportDialog";
import { ScanPropertiesPanel } from "./ScanPropertiesPanel";
import { SourcePdfViewer } from "./SourcePdfViewer";
import { StructureTree } from "./StructureTree";
import { mergeItems, scanApi, type ApprovalResult, type ScanRunView } from "./scan-client";

/**
 * A revisão da proposta de scan (D47, §34–§37 do prompt 03): estrutura à esquerda, o PDF com as
 * âncoras ao centro, as propriedades à direita — numa tela própria, de largura inteira.
 *
 * Enquanto a execução anda, a tela só acompanha o estado (sem carregar itens a cada batida); pronta
 * a proposta, a lista chega e a revisão começa. Fechar a aba não para nada: o laço é do servidor.
 */

const CSS = `
.lbb-scan-ws{display:flex;flex-direction:column;height:calc(100vh - 96px);min-height:520px}
.lbb-scan-ws-top{display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-4);align-items:center;padding:var(--space-2) var(--space-4);border-bottom:1px solid var(--border-subtle);background:var(--surface)}
.lbb-scan-ws-top .grow{flex:1}
.lbb-scan-ws-top select{width:auto;max-width:260px}
.lbb-scan-ws-regions{white-space:nowrap}
.lbb-scan-ws-regions select{width:auto}
.lbb-scan-ws-grid{flex:1;display:grid;grid-template-columns:minmax(340px,27%) 1fr minmax(340px,26%);min-height:0}
.lbb-scan-ws-col{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--border-subtle);background:var(--surface)}
.lbb-scan-ws-col:last-child{border-right:0}
.lbb-scan-ws-colhead{display:flex;gap:var(--space-2);align-items:center;padding:var(--space-2) var(--space-3);border-bottom:1px solid var(--border-subtle);font-size:var(--text-meta);color:var(--text-secondary);flex-wrap:wrap}
.lbb-scan-progress{width:160px;height:6px;border-radius:3px;background:var(--surface-sunken);overflow:hidden}
.lbb-scan-progress > span{display:block;height:100%;background:var(--accent);transition:width .4s ease}
.lbb-scan-progress[data-indeterminate] > span{width:35%;animation:lbb-scan-slide 1.2s ease-in-out infinite}
.lbb-scan-pulse{width:8px;height:8px;border-radius:50%;background:var(--accent);animation:lbb-scan-pulse 1.2s ease-in-out infinite;flex:none}
@keyframes lbb-scan-slide{from{transform:translateX(-100%)}to{transform:translateX(290%)}}
@keyframes lbb-scan-pulse{0%,100%{opacity:.25}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){.lbb-scan-progress[data-indeterminate] > span,.lbb-scan-pulse{animation:none;opacity:1}}
.lbb-scan-ws-empty{padding:var(--space-6);color:var(--text-muted)}
.lbb-scan-ws-regions{display:flex;align-items:center;gap:var(--space-2);padding:var(--space-1) var(--space-3);font-size:var(--text-meta);border-bottom:1px solid var(--border-subtle);background:var(--surface)}
`;

export interface ScanReviewProps {
  readonly publicationId: string;
  readonly runId: string;
  readonly fileUrl: string;
  readonly profileLabel: string;
  readonly kinds: readonly ScanKind[];
  /** O id do perfil que saiu do registro, quando saiu — a proposta está congelada (ADR 0008). */
  readonly profileMissing?: string | null;
  /** Os perfis para os quais dá para trocar sem perder a revisão. */
  readonly profiles?: readonly { readonly id: string; readonly label: string }[];
  readonly destinations: readonly { readonly id: string; readonly title: string; readonly depth: number }[];
  readonly aiAvailable: boolean;
  readonly mathAvailable: boolean;
  readonly initial: { readonly run: ScanRunView; readonly items: readonly ScanItem[] };
}

/**
 * O andamento que a barra mostra. Lendo, conta páginas; na IA e na matemática, conta lotes e
 * itens; nas etapas curtas (ou antes da primeira contagem) não há número — a barra fica
 * indeterminada, para não parecer cheia e parada.
 */
function runProgress(run: ScanRunView): { readonly percent: number | null; readonly text: string } {
  if (run.state === "QUEUED" || run.state === "EXTRACTING") {
    const total = run.pageTo - run.pageFrom + 1;
    const done = Math.max(0, run.lastPageRead - run.pageFrom + 1);
    if (run.pageTo <= 0 || total <= 0) return { percent: null, text: "abrindo o PDF" };
    return { percent: (done / total) * 100, text: `página ${Math.max(run.lastPageRead, run.pageFrom - 1)} de ${run.pageTo}` };
  }
  if ((run.state === "SEMANTIC_REVIEW" || run.state === "RECOGNIZING_MATH" || run.state === "CLASSIFYING_STRUCTURE") && run.stepTotal > 0) {
    const unit = run.state === "SEMANTIC_REVIEW" ? "lote" : "item";
    return {
      percent: (run.stepDone / run.stepTotal) * 100,
      text: `${unit} ${Math.min(run.stepDone + 1, run.stepTotal)} de ${run.stepTotal}`,
    };
  }
  return { percent: null, text: "" };
}
const FILTERS: readonly ViewFilter[] = ["all", "pending", "low", "problems", "structure"];

export function ScanReview({
  publicationId,
  runId,
  fileUrl,
  profileLabel,
  kinds,
  profileMissing = null,
  profiles = [],
  destinations,
  aiAvailable,
  mathAvailable,
  initial,
}: ScanReviewProps) {
  injectCss("lbb-scan-ws", CSS);

  const [run, setRun] = useState(initial.run);
  const [items, setItems] = useState<readonly ScanItem[]>(initial.items);
  const [selectedId, setSelectedId] = useState<string | null>(initial.items[0]?.id ?? null);
  const [regionIndex, setRegionIndex] = useState(0);
  const [page, setPage] = useState(initial.items[0]?.regions[0]?.pageNumber ?? initial.run.pageFrom);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState<ViewFilter>("all");
  const [drawing, setDrawing] = useState<"region" | "item" | null>(null);
  const [newKind, setNewKind] = useState<ScanKind>(kinds.includes("EXERCISE") ? "EXERCISE" : (kinds[kinds.length - 1] ?? "QUESTION"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const [includeSuggested, setIncludeSuggested] = useState(true);
  const [approval, setApproval] = useState<ApprovalResult | null>(null);
  /** Reimportar (D57): o diálogo confere os números antes de qualquer coisa ser apagada. */
  const [removing, setRemoving] = useState(false);
  const router = useRouter();

  const inProgress = isInProgress(run.state);

  // Acompanhar a execução: só o estado enquanto anda, a proposta inteira quando termina.
  useEffect(() => {
    if (!inProgress || run.interrupted) return;
    const timer = window.setInterval(() => {
      void scanApi
        .get(runId, false)
        .then(async ({ run: next }) => {
          setRun(next);
          if (!isInProgress(next.state)) {
            const full = await scanApi.get(runId, true);
            setRun(full.run);
            setItems(full.items);
            setSelectedId((current) => current ?? full.items[0]?.id ?? null);
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [inProgress, run.interrupted, runId]);

  const visible = useMemo(() => filterWithAncestors(items, filter), [items, filter]);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const counts = useMemo(() => countsByState(items), [items]);
  const structure = useMemo(() => structureTally(items), [items]);
  const overlays = useMemo(() => overlaysForPage(items, page, selectedId), [items, page, selectedId]);

  const select = useCallback(
    (id: string, additive = false, region = 0) => {
      if (additive) {
        setMarked((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        return;
      }
      setMarked(new Set());
      setSelectedId(id);
      setRegionIndex(region);
      const item = items.find((candidate) => candidate.id === id);
      const target = item?.regions[region]?.pageNumber;
      if (target) setPage(target);
    },
    [items],
  );

  const apply = useCallback(
    async (operation: ReviewOperation) => {
      setBusy(true);
      setError(null);
      try {
        const { changed, deletedIds } = await scanApi.review(runId, operation);
        setItems((current) => mergeItems(current, changed, deletedIds));
        if (operation.type === "addItem") {
          const created = changed.find((item) => item.origin === "MANUAL" && !items.some((i) => i.id === item.id));
          if (created) setSelectedId(created.id);
        }
        if (operation.type === "merge") setMarked(new Set());
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : String(problem));
      } finally {
        setBusy(false);
      }
    },
    [items, runId],
  );

  const reprocess = useCallback(
    async (what: "ai" | "math" | "figure") => {
      if (!selectedId) return;
      setBusy(true);
      setError(null);
      try {
        const { item } = await scanApi.reprocess(runId, selectedId, what);
        setItems((current) => mergeItems(current, [item], []));
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : String(problem));
      } finally {
        setBusy(false);
      }
    },
    [runId, selectedId],
  );

  const approve = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await scanApi.approve(runId, destination || null, includeSuggested);
      setApproval(result);
      const full = await scanApi.get(runId, true);
      setRun(full.run);
      setItems(full.items);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  }, [destination, includeSuggested, runId]);

  const control = useCallback(
    async (action: "cancel" | "resume") => {
      setError(null);
      try {
        if (action === "cancel") await scanApi.cancel(runId);
        else await scanApi.resume(runId);
        const { run: next } = await scanApi.get(runId, false);
        setRun(next);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : String(problem));
      }
    },
    [runId],
  );

  // Atalhos: A aceita, X rejeita, J/K andam pelo que falta decidir.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (!selected || busy || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "a") void apply({ type: "accept", itemIds: [selected.id] });
      else if (key === "x") void apply({ type: "reject", itemIds: [selected.id] });
      else if (key === "j" || key === "k") {
        const rows = flattenTree(items).map((row) => row.item);
        const index = rows.findIndex((item) => item.id === selected.id);
        const step = key === "j" ? 1 : -1;
        for (let i = index + step; i >= 0 && i < rows.length; i += step) {
          const candidate = rows[i];
          if (candidate && !candidate.documentNodeId && candidate.reviewState !== "APPROVED" && candidate.reviewState !== "REJECTED") {
            select(candidate.id);
            break;
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [apply, busy, items, select, selected]);

  const progress = runProgress(run);
  const pendingApproval = counts.accepted + (includeSuggested ? counts.suggested : 0);
  const outros = profiles.filter((option) => option.id !== run.profileId);

  /*
    A troca cria execução nova e leva a tela para ela: a anterior continua inteira, do lado, e
    comparar as duas é justamente o que quem afina perfil quer fazer.
  */
  const switchTo = async (profileId: string) => {
    if (profileId === "") return;
    setBusy(true);
    try {
      const { run: nova } = await scanApi.switchProfile(runId, profileId);
      router.push(`/publications/${publicationId}/scan/${nova.id}`);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setBusy(false);
    }
  };

  return (
    <div className="lbb-scan-ws">
      <div className="lbb-scan-ws-top">
        <Badge tone={run.state === "FAILED" ? "danger" : inProgress ? "info" : run.state === "APPROVED" ? "ok" : "accent"}>
          {run.interrupted ? "interrompida" : run.stateLabel}
        </Badge>
        <span style={{ color: "var(--text-secondary)" }}>
          {profileLabel} · páginas {run.pageFrom}–{run.pageTo || "?"}
          {run.pageOffset !== null ? ` · impressa = PDF − ${run.pageOffset}` : ""}
        </span>
        {/*
          Trocar de perfil sem perder a revisão. Some enquanto a varredura anda: trocar
          no meio dela herdaria de uma proposta pela metade.
        */}
        {!inProgress && outros.length > 0 && (
          <Select
            aria-label="Varrer de novo com outro perfil"
            value=""
            disabled={busy}
            onChange={(event) => void switchTo(event.target.value)}
          >
            <option value="">Trocar de perfil…</option>
            {outros.map((option) => (
              <option key={option.id} value={option.id}>
                Varrer com {option.label}
              </option>
            ))}
          </Select>
        )}
        {inProgress && !run.interrupted && (
          <>
            <span className="lbb-scan-pulse" aria-hidden="true" />
            <div
              className="lbb-scan-progress"
              role="progressbar"
              aria-label={`Andamento: ${run.stateLabel}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent === null ? undefined : Math.round(progress.percent)}
              data-indeterminate={progress.percent === null ? "" : undefined}
            >
              <span style={progress.percent === null ? undefined : { width: `${Math.max(0, Math.min(100, progress.percent))}%` }} />
            </div>
            {progress.text && <span>{progress.text}</span>}
            {run.thermalPause !== null && <Badge tone="warn">{run.thermalPause}</Badge>}
            {run.state === "SEMANTIC_REVIEW" && run.aiModel && (
              <span style={{ color: "var(--text-muted)", fontSize: "var(--text-meta)" }}>{run.aiModel}</span>
            )}
            {run.state === "RECOGNIZING_MATH" && run.mathModel && (
              <span style={{ color: "var(--text-muted)", fontSize: "var(--text-meta)" }}>{run.mathModel}</span>
            )}
          </>
        )}
        {inProgress && !run.interrupted && (
          <Button size="sm" variant="ghost" onClick={() => void control("cancel")}>
            Cancelar
          </Button>
        )}
        {(run.interrupted || run.state === "FAILED" || run.state === "CANCELLED") && (
          <Button size="sm" variant="primary" onClick={() => void control("resume")}>
            Retomar da página {run.lastPageRead + 1}
          </Button>
        )}
        {!inProgress && (
          <Button size="sm" variant="ghost" icon="archive" onClick={() => setRemoving(true)}>
            Apagar…
          </Button>
        )}
        {run.metrics && (
          <span style={{ color: "var(--text-muted)", fontSize: "var(--text-meta)" }}>
            {run.metrics.items} itens · {run.metrics.regions} âncoras · {run.metrics.multiPage} atravessam página ·{" "}
            {run.aiCalls} chamadas à IA · {run.mathCalls} reconhecimentos
            {structure.resolved + structure.denied > 0 &&
              ` · listas duvidosas: a IA resolveu ${structure.resolved} e negou ${structure.denied}`}
          </span>
        )}
        <span className="grow" />
        {!inProgress && items.length > 0 && (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || counts.suggested === 0}
              onClick={() => void apply({ type: "acceptSuggested" })}
            >
              Aceitar sugeridos ({counts.suggested})
            </Button>
            <Select size="sm" value={destination} aria-label="Destino da aprovação" onChange={(event) => setDestination(event.target.value)}>
              <option value="">Raiz do livro</option>
              {destinations.map((node) => (
                <option key={node.id} value={node.id}>
                  {"  ".repeat(node.depth)}
                  {node.title}
                </option>
              ))}
            </Select>
            <Checkbox label="incluir sugeridos" checked={includeSuggested} onChange={(event) => setIncludeSuggested(event.target.checked)} />
            <Button size="sm" variant="primary" icon="check" loading={busy} disabled={pendingApproval === 0} onClick={() => void approve()}>
              Aprovar {pendingApproval}
            </Button>
          </>
        )}
      </div>

      {inProgress && !run.interrupted && run.thermalPause !== null && (
        <Banner tone="warn" title="Varredura em pausa">
          {run.thermalPause[0]?.toUpperCase()}
          {run.thermalPause.slice(1)}. Ela volta sozinha quando a máquina esfriar; o que já foi lido está guardado.
        </Banner>
      )}
      {profileMissing !== null && (
        <Banner tone="warn" title="Esta proposta está congelada">
          O perfil <strong>{profileMissing}</strong> não está mais no código. Dá para ler tudo e
          aprovar como está — a aprovação usa o retrato do perfil, guardado no dia da varredura.
          O que não dá é editar os itens: mudar tipo ou lugar pergunta ao perfil quem pode conter
          quem, e isso é código, não dado. Devolver o perfil ao código destrava a edição.
        </Banner>
      )}
      {run.error && (
        <Banner tone={run.state === "AWAITING_PROFILE" ? "warn" : "danger"} title={run.state === "AWAITING_PROFILE" ? "À espera do perfil" : "A execução falhou"}>
          {run.error}
          {run.state === "AWAITING_PROFILE"
            ? " As páginas já lidas estão guardadas: devolva o perfil ao código e peça de novo, que a varredura continua daqui."
            : ". As páginas já lidas estão guardadas; retomar continua de onde parou."}
        </Banner>
      )}
      {run.warnings.length > 0 && (
        <Banner tone="warn" title="Avisos da execução">
          {run.warnings.slice(0, 4).join(" · ")}
          {run.warnings.length > 4 ? ` · e mais ${run.warnings.length - 4}` : ""}
        </Banner>
      )}
      {error && (
        <Banner tone="danger" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}
      {removing && (
        <RemoveImportDialog
          runId={runId}
          onClose={() => setRemoving(false)}
          onRemoved={(scope) => {
            // Apagada a execução, esta tela deixou de ter assunto: quem apagou quer varrer de
            // novo, e é a tela de scan do livro que oferece isso.
            router.push(`/publications/${publicationId}/scan${scope === "import" ? "?importacao=apagada" : ""}`);
          }}
        />
      )}
      {approval && (
        <Banner tone="ok" title="Aprovado" onDismiss={() => setApproval(null)}
          actions={
            <Button size="sm" variant="secondary" href={`/publications/${publicationId}/editor`}>
              Abrir o livro no editor
            </Button>
          }
        >
          {approval.summary.createdNodes} nós criados ({approval.summary.createdQuestions} questões a revisar
          {approval.summary.subquestions > 0 && `, ${approval.summary.subquestions} delas subquestões`}
          {approval.summary.flaggedQuestions > 0 && `, ${approval.summary.flaggedQuestions} em "Com problema"`}),{" "}
          {approval.summary.reusedNodes} reaproveitados, {approval.summary.bodyAppends} trechos de teoria,{" "}
          {approval.summary.statementAppends} figuras nos enunciados, {approval.summary.answers} respostas nas questões,{" "}
          {approval.summary.alreadyInCollection} já estavam no acervo, {approval.summary.anchors} âncoras.
          {approval.skipped.length > 0 && ` ${approval.skipped.length} ficaram de fora: ${[...new Set(approval.skipped.map((s) => s.reason))].join("; ")}.`}
        </Banner>
      )}

      <div className="lbb-scan-ws-grid">
        <section className="lbb-scan-ws-col" aria-label="Estrutura">
          <div className="lbb-scan-ws-colhead">
            <strong>Estrutura</strong>
            <span>
              {counts.needsReview} a revisar · {counts.suggested} sugeridos · {counts.accepted} aceitos · {counts.inCollection} no acervo
            </span>
          </div>
          <div className="lbb-scan-ws-colhead">
            <Segmented
              options={FILTERS.map((id) => ({ id, label: FILTER_LABELS[id] }))}
              value={filter}
              onChange={(id) => setFilter(id as ViewFilter)}
            />
          </div>
          {inProgress && items.length === 0 ? (
            <div className="lbb-scan-ws-empty" role="status">
              <strong style={{ color: "var(--text-primary)" }}>
                {run.interrupted ? "Interrompida" : `Agora: ${run.stateLabel}`}
                {!run.interrupted && progress.text ? ` — ${progress.text}` : ""}
                {!run.interrupted && run.thermalPause !== null ? ` (${run.thermalPause})` : ""}
              </strong>
              <br />
              A proposta aparece aqui quando a execução terminar. Pode fechar a aba: o scan continua.
            </div>
          ) : items.length === 0 ? (
            <div className="lbb-scan-ws-empty">Nenhum item foi proposto. Confira o perfil escolhido ou marque itens à mão no PDF.</div>
          ) : (
            <StructureTree items={visible} selectedId={selectedId} marked={marked} onSelect={(id, additive) => select(id, additive)} />
          )}
        </section>

        <section className="lbb-scan-ws-col" aria-label="PDF">
          <div className="lbb-scan-ws-regions">
            {selected && selected.regions.length > 1 && (
              <>
                <Button size="sm" variant="ghost" onClick={() => select(selected.id, false, cycleRegion(selected.regions.length, regionIndex, -1))}>
                  ◀
                </Button>
                <span>
                  Âncora {regionIndex + 1} de {selected.regions.length}
                </span>
                <Button size="sm" variant="ghost" onClick={() => select(selected.id, false, cycleRegion(selected.regions.length, regionIndex, 1))}>
                  ▶
                </Button>
              </>
            )}
            <span style={{ flex: 1 }} />
            <Select size="sm" value={newKind} aria-label="Tipo do item novo" onChange={(event) => setNewKind(event.target.value as ScanKind)}>
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </option>
              ))}
            </Select>
            <Button size="sm" variant={drawing === "item" ? "primary" : "secondary"} disabled={busy || inProgress} onClick={() => setDrawing((d) => (d === "item" ? null : "item"))}>
              {drawing === "item" ? "Desenhe o item no PDF…" : "Marcar item novo"}
            </Button>
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <SourcePdfViewer
              fileUrl={fileUrl}
              pageNumber={page}
              onPageChange={setPage}
              overlays={overlays}
              onSelect={(id, region) => select(id, false, region)}
              editable={selected && !selected.documentNodeId ? { id: selected.id, regionIndex } : null}
              onResize={(id, index, box) => void apply({ type: "resizeRegion", itemId: id, regionIndex: index, box })}
              drawing={drawing !== null}
              onDraw={(pageNumber, box) => {
                const mode = drawing;
                setDrawing(null);
                if (mode === "region" && selected) {
                  void apply({ type: "addRegion", itemId: selected.id, region: { pageNumber, box, role: "CONTINUATION" } });
                } else if (mode === "item") {
                  const parent = selected ? (items.find((i) => i.key === selected.parentKey) ?? null) : null;
                  void apply({
                    type: "addItem",
                    kind: newKind,
                    parentId: parent?.id ?? null,
                    afterId: selected?.id ?? null,
                    region: { pageNumber, box, role: "PRIMARY" },
                  });
                }
              }}
            />
          </div>
        </section>

        <section className="lbb-scan-ws-col" aria-label="Propriedades">
          {selected ? (
            <ScanPropertiesPanel
              item={selected}
              items={items}
              kinds={kinds}
              regionIndex={regionIndex}
              marked={marked}
              drawing={drawing === "region"}
              busy={busy}
              publicationId={publicationId}
              aiAvailable={aiAvailable}
              mathAvailable={mathAvailable}
              onRegion={(index) => select(selected.id, false, index)}
              onOperation={(operation) => void apply(operation)}
              onReprocess={(what) => void reprocess(what)}
              onToggleDraw={() => setDrawing((d) => (d === "region" ? null : "region"))}
            />
          ) : (
            <div className="lbb-scan-ws-empty">Escolha um item na estrutura ou clique numa marca do PDF.</div>
          )}
        </section>
      </div>
    </div>
  );
}
