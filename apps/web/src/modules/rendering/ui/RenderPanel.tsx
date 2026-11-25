"use client";

import { useCallback, useEffect, useState } from "react";

import { Badge, Banner, Button, Segmented, Tabs } from "@/design-system";
import type { RenderDiagnostic } from "@latexbookbank/render-contract";
import type {
  RenderArtifactDto,
  RenderJobResponse,
} from "@modules/rendering/application/render-job-contract";
import { QUESTION_FIELD_LABELS } from "@modules/latex/domain/latex-language";
import {
  audienceSummary,
  downloadFileName,
  RENDER_AUDIENCES,
  staleAudienceWarning,
  type RenderAudience,
} from "@modules/rendering/domain/render-audience";
import {
  locateBodyLine,
  type RenderSourceField,
  type RenderSourceSpan,
} from "@modules/rendering/domain/build-render-bundle";

/**
 * O resultado da compilação autoritativa (spec §12).
 *
 * A regra que organiza este arquivo é a do checklist visual §34: **erro de TeX aparece como
 * diagnóstico, não como stack trace cru**. O log completo continua a um clique, na aba "Log",
 * porque toda tradução perde alguma coisa — mas ele não é o que aparece primeiro.
 */

/** Um arquivo do job, como a rota o manda. */
export type RenderArtifactView = RenderArtifactDto;

/**
 * O resultado como a rota o manda (`render-job-contract.ts`, ADR 0010).
 *
 * O log, o corpo enviado e o mapa de linhas ficam opcionais para o painel: ele os mostra quando
 * vêm e diz que não há quando não vêm. O corpo vem do servidor porque é ele quem monta: a tela
 * mostrava o enunciado e chamava aquilo de "o corpo enviado", o que era falso desde que a
 * montagem passou a incluir as alternativas.
 */
export type RenderOutcomeView = Omit<RenderJobResponse, "stdout" | "sourceLatex" | "sourceMap"> &
  Partial<Pick<RenderJobResponse, "stdout" | "sourceLatex" | "sourceMap">>;

/** Um lugar no editor: qual campo e qual linha dentro dele. */
export interface DiagnosticTarget {
  /** Sem `subquestions`: o texto delas é de outras questões, e não há aba deste editor para ele. */
  readonly field: Exclude<RenderSourceField, "subquestions">;
  readonly line: number;
}

export type RenderStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | {
      readonly kind: "done";
      readonly outcome: RenderOutcomeView;
      /** Sob qual saída este resultado foi compilado. Ver `render-audience`. */
      readonly saida: RenderAudience;
    }
  /** Worker fora do ar ou não configurado — **não** é erro do documento. */
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

export interface RenderPanelProps {
  readonly status: RenderStatus;
  readonly onRender: () => void;
  /** O que mostrar na aba Fonte antes da primeira compilação — o corpo real vem no resultado. */
  readonly sourceLatex: string;
  /**
   * Levar o cursor até o diagnóstico.
   *
   * Ausente quando não há editor para levar (a prévia do agente, por exemplo): aí o diagnóstico
   * continua listado, só não vira botão. Um botão que não leva a lugar nenhum é pior que texto.
   */
  readonly onGoToDiagnostic?: (target: DiagnosticTarget) => void;
  /**
   * Qual questão este painel está mostrando.
   *
   * Serve a uma coisa só: esquecer a última compilação boa ao trocar de questão. Exibir o PDF de
   * outra questão como "o último que deu certo" é a pior forma de errar — parece certo e é de
   * outro documento.
   */
  readonly questionKey?: string;
  /**
   * A saída escolhida agora, e como trocá-la.
   *
   * Ausente na prévia do agente, que não tem escolha a oferecer: lá o painel é só o resultado.
   */
  readonly saida?: RenderAudience;
  readonly onSaidaChange?: (saida: RenderAudience) => void;
}

type PanelTab = "pdf" | "png" | "log" | "source";

const TABS = [
  { id: "pdf", label: "PDF" },
  { id: "png", label: "PNG" },
  { id: "log", label: "Log" },
  { id: "source", label: "Fonte" },
] as const;

/**
 * O nome do campo, como está escrito na aba.
 *
 * O rótulo do diagnóstico precisa bater com o que a pessoa vê no editor — dizer
 * "complementLatex" mandaria procurar uma aba que não existe com esse nome.
 */
const FIELD_LABEL: Record<RenderSourceField, string> = {
  ...QUESTION_FIELD_LABELS,
  options: "Alternativas",
  subquestions: "Subquestões",
};

const artifactUrl = (jobId: string, name: string): string =>
  `/api/render-jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(name)}`;

export function RenderPanel({
  status,
  onRender,
  sourceLatex,
  onGoToDiagnostic,
  questionKey,
  saida,
  onSaidaChange,
}: RenderPanelProps) {
  const [tab, setTab] = useState<PanelTab>("pdf");
  const [expanded, setExpanded] = useState(false);
  const render = useCallback(() => onRender(), [onRender]);

  const outcome = status.kind === "done" ? status.outcome : null;

  /**
   * A última compilação que deu certo — e por que ela precisa sobreviver à seguinte que falhar.
   *
   * O protótipo (1244) promete: *"O último PNG válido continua na aba PNG; o PDF sob demanda usa
   * sempre a última compilação bem-sucedida."* Não era verdade aqui. Uma compilação que falha
   * substitui o resultado anterior no estado do painel, e a aba do PDF fica vazia — a pessoa
   * perde de vista o PDF bom que tinha há dez segundos, no exato momento em que quer comparar o
   * que quebrou com o que funcionava.
   *
   * Os artefatos do job antigo continuam no servidor: eles são buscados por `jobId`, e nada os
   * apaga. O que faltava era o painel lembrar de qual era.
   */
  const [ultimoBom, setUltimoBom] = useState<RenderOutcomeView | null>(null);
  /** A saída sob a qual `ultimoBom` foi compilado — anda junto com ele, e não com a tela. */
  const [saidaDoUltimoBom, setSaidaDoUltimoBom] = useState<RenderAudience | null>(null);
  const [chaveVista, setChaveVista] = useState(questionKey);

  /*
   * Ajuste **durante o render**, e não num efeito.
   *
   * É o padrão que o React documenta para estado derivado de props, e é o que o lint deste projeto
   * exige: `setState` dentro de `useEffect` dispara um segundo render em cascata, e aqui o valor
   * novo já é conhecido no primeiro. O React descarta este render e refaz antes de pintar, sem
   * frame intermediário.
   */
  if (chaveVista !== questionKey) {
    // Trocar de questão zera a memória: o PDF de outra questão exibido como "o último bom" desta
    // seria a pior forma de errar — parece certo e é de outro documento.
    setChaveVista(questionKey);
    setUltimoBom(null);
    setSaidaDoUltimoBom(null);
  } else if (outcome?.success === true && ultimoBom !== outcome) {
    setUltimoBom(outcome);
    setSaidaDoUltimoBom(status.kind === "done" ? status.saida : null);
  }

  const falhou = outcome !== null && !outcome.success;
  /** O que a aba do PDF mostra: o resultado atual quando prestou, senão o último que prestou. */
  const exibido = falhou ? ultimoBom : outcome;

  /*
   * A saída do que está na tela — do último bom quando é ele que aparece, do resultado atual
   * quando é ele. Comparar com a saída escolhida agora é o que produz o aviso.
   */
  const saidaExibida =
    exibido === null
      ? null
      : falhou
        ? saidaDoUltimoBom
        : status.kind === "done"
          ? status.saida
          : null;

  const avisoDeSaida = saida === undefined ? null : staleAudienceWarning(saida, saidaExibida);

  // O corpo de verdade quando existe; o enunciado da tela enquanto não se compilou nada. A
  // diferença aparece assim que a questão tem alternativas — elas entram no documento e não no
  // rascunho que esta tela conhece.
  const bodyLatex = outcome?.sourceLatex ?? sourceLatex;

  /**
   * `Esc` sai da tela cheia.
   *
   * Aqui a escuta global é o comportamento certo, e não o vazamento que ela é no editor: em tela
   * cheia este painel **é** a tela, e `Esc` é o gesto que todo mundo tenta primeiro. Fora dela o
   * efeito nem registra o listener.
   */
  useEffect(() => {
    if (!expanded) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        ...(expanded
          ? {
              // Camada por cima do workbench, e não a Fullscreen API do navegador: esta sai com o
              // `Esc` de sempre, funciona dentro de iframe e não depende de um gesto que o
              // navegador pode recusar. O PDF ganha a tela, que é o que se pediu.
              position: "fixed" as const,
              inset: 0,
              zIndex: 60,
              background: "var(--surface)",
            }
          : {}),
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
          padding: "var(--space-2) var(--space-3)",
          borderBottom: "1px solid var(--border-default)",
        }}
      >
        <Tabs
          tabs={TABS.map((t) => ({ id: t.id, label: t.label }))}
          value={tab}
          onChange={(id) => setTab(id as PanelTab)}
          aria-label="Resultado da compilação"
        />

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <StatusBadge status={status} />
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={expanded}
            onClick={() => setExpanded((open) => !open)}
            title={expanded ? "Sair da tela cheia (Esc)" : "Abrir em tela cheia"}
          >
            {expanded ? "Sair da tela cheia" : "Tela cheia"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={render}
            disabled={status.kind === "running"}
            // O atalho no rótulo acessível, não só no título: quem navega por teclado não passa
            // o mouse para descobrir que ele existe.
            aria-keyshortcuts="Control+Enter"
            title="Compilar (Ctrl+Enter)"
          >
            Compilar
          </Button>
        </div>
      </div>

      {/*
        A saída — `Aluno` · `Professor` (protótipo, 1064–1091).

        Numa linha só dela, e não ao lado das abas, porque foi o que o protótipo fez e por uma
        razão que o primeiro e2e provou: com `Compilar`, `Tela cheia` e o selo de estado na mesma
        faixa, o resumo em mono era espremido a zero — presente no DOM, invisível na tela. É a
        forma mais convincente de não dizer nada.

        E fica **no cabeçalho do render**, não nas preferências: é decisão por compilação, e
        precisa estar à vista no momento em que se aperta Compilar. Escondida num menu de ajustes,
        ninguém descobre que a resolução podia sair no PDF.
      */}
      {saida !== undefined && onSaidaChange !== undefined && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
            padding: "var(--space-2) var(--space-3)",
            borderBottom: "1px solid var(--border-default)",
            minWidth: 0,
          }}
        >
          <Segmented
            options={RENDER_AUDIENCES.map((opcao) => ({
              id: opcao.id,
              label: opcao.label,
              showLabel: true,
            }))}
            value={saida}
            onChange={(id) => onSaidaChange(id as RenderAudience)}
            aria-label="O que entra no render"
          />
          <span
            style={{
              flex: "1 1 auto",
              minWidth: 0,
              fontFamily: "var(--font-mono)",
              fontSize: "var(--text-micro)",
              color: "var(--text-muted)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={audienceSummary(saida)}
          >
            {audienceSummary(saida)}
          </span>
        </div>
      )}

      {status.kind === "unavailable" && (
        <div style={{ padding: "var(--space-3)" }}>
          {/* `warn` e não `danger`: não há nada errado com o documento, e pintar de vermelho
              mandaria a pessoa procurar defeito no texto dela. */}
          <Banner tone="warn" title="Compilação indisponível">
            {status.message}
          </Banner>
        </div>
      )}

      {status.kind === "error" && (
        <div style={{ padding: "var(--space-3)" }}>
          <Banner tone="danger" title="Falha ao compilar">
            {status.message}
          </Banner>
        </div>
      )}

      {/*
        A garantia, no instante da falha (protótipo, 1243–1245).

        Um render que falha devolve uma parede de erro do TeX, e a primeira pergunta de quem a lê
        não é sobre o `\hbox`: é "perdi alguma coisa?". A resposta é **não** em duas frentes, e as
        duas são verdade — o texto nunca passou pelo render, e o PDF anterior continua no servidor,
        buscável pelo `jobId` do job que deu certo.

        É a mesma frase que faltava no autosave e na espera do reconhecimento: durante a falha é
        quando ela vale.
      */}
      {falhou && (
        <div style={{ padding: "var(--space-3) var(--space-3) 0" }}>
          <Banner tone="danger" title="O render falhou — o texto continua salvo">
            {ultimoBom
              ? "A última compilação que deu certo continua nas abas PDF e PNG, e é ela que vale até esta passar."
              : "Nada foi compilado com sucesso ainda nesta sessão, então não há PDF anterior para mostrar."}
          </Banner>
        </div>
      )}

      {/*
        O resultado na tela é de outra saída (protótipo, 1168–1172).

        O item mais grave desta rodada, e o único que não é informação faltando: sem este aviso,
        trocar para `Professor` e baixar o PDF que já estava aberto entrega o arquivo **de aluno**,
        sem gabarito, para quem tem certeza de estar levando a versão com ele.

        Fica em `warn` e não em `danger` porque nada quebrou — o arquivo é bom, só é o outro.
      */}
      {avisoDeSaida !== null && (
        <div style={{ padding: "var(--space-3) var(--space-3) 0" }}>
          <Banner tone="warn" title="Este resultado é de outra saída">
            {avisoDeSaida}
          </Banner>
        </div>
      )}

      {outcome !== null && outcome.diagnostics.length > 0 && (
        <div style={{ padding: "var(--space-3) var(--space-3) 0" }}>
          <Diagnostics
            diagnostics={outcome.diagnostics}
            {...(outcome.sourceMap ? { spans: outcome.sourceMap } : {})}
            {...(onGoToDiagnostic ? { onGoTo: onGoToDiagnostic } : {})}
          />
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "var(--space-3)" }}>
        {tab === "source" ? (
          <SourceView latex={bodyLatex} />
        ) : status.kind === "running" ? (
          // Progresso, não spinner mudo: o critério do §34 é "render mostra progresso", e uma
          // roda girando não diz se travou.
          <p style={{ color: "var(--text-secondary)" }}>Compilando com o TeX…</p>
        ) : outcome === null ? (
          <EmptyHint />
        ) : tab === "log" ? (
          // O log é **sempre** o da compilação atual: é ele que explica a falha, e mostrar o log
          // da compilação bem-sucedida ao lado de uma falha seria esconder a evidência.
          <LogView outcome={outcome} />
        ) : exibido === null ? (
          <EmptyHint />
        ) : tab === "pdf" ? (
          <PdfView outcome={exibido} saida={saidaExibida} questionKey={questionKey} />
        ) : tab === "png" ? (
          <PngView outcome={exibido} />
        ) : (
          <LogView outcome={exibido} />
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { readonly status: RenderStatus }) {
  switch (status.kind) {
    case "running":
      return <Badge tone="info">compilando…</Badge>;
    case "unavailable":
      return <Badge tone="warn">worker fora</Badge>;
    case "error":
      return <Badge tone="danger">erro</Badge>;
    case "done":
      return status.outcome.cacheHit ? (
        // Sem esta marca, um render instantâneo pareceria falha de atualização e a pessoa
        // clicaria de novo achando que não pegou.
        <Badge tone="neutral">cache</Badge>
      ) : (
        <Badge tone={status.outcome.success ? "ok" : "danger"}>
          {status.outcome.success ? `${status.outcome.durationMs} ms` : "falhou"}
        </Badge>
      );
    default:
      return null;
  }
}

function EmptyHint() {
  return (
    <p style={{ color: "var(--text-secondary)" }}>
      Nada compilado ainda. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> gera o PDF autoritativo — o preview
      rápido ao lado é aproximado.
    </p>
  );
}

/**
 * Os diagnósticos, em lista.
 *
 * Erro primeiro, e `info` fica escondido atrás de um contador: `Overfull \hbox` aparece às dezenas
 * em documento saudável, e misturá-lo com os erros faria a lista virar ruído — que é o mesmo que
 * não ter lista.
 */
function Diagnostics({
  diagnostics,
  spans,
  onGoTo,
}: {
  readonly diagnostics: readonly RenderDiagnostic[];
  readonly spans?: readonly RenderSourceSpan[];
  readonly onGoTo?: (target: DiagnosticTarget) => void;
}) {
  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warning");
  const infos = diagnostics.length - errors.length - warnings.length;

  return (
    <div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
        {[...errors, ...warnings].map((diagnostic, index) => {
          // Só é clicável quando **existe** para onde ir. Sem mapa (compilação antiga) ou sem
          // linha (erro de preâmbulo) o item continua na lista como texto: um botão que não leva
          // a lugar nenhum ensina a pessoa a não clicar nos outros.
          const at =
            onGoTo && spans && diagnostic.line !== null
              ? locateBodyLine(spans, diagnostic.line)
              : null;
          // `origin` no domínio, `field` aqui: para quem edita, o destino é uma **aba**, e é assim
          // que o rótulo do botão fala. Traduzir na fronteira é mais barato que impor a palavra do
          // domínio à tela — ou a da tela ao domínio.
          // O erro numa subquestão fica na lista, sem botão: a linha é de outra questão.
          const target =
            at === null || at.origin === "subquestions"
              ? null
              : { field: at.origin, line: at.line };

          const content = (
            <>
              <span
                style={{
                  color: diagnostic.severity === "error" ? "var(--danger)" : "var(--warn)",
                  flexShrink: 0,
                }}
              >
                {diagnostic.line === null ? "—" : `L${diagnostic.line}`}
              </span>
              <span style={{ color: "var(--text-primary)", textAlign: "left" }}>
                {diagnostic.message}
              </span>
            </>
          );

          const shared = {
            display: "flex",
            gap: "var(--space-2)",
            fontSize: "var(--text-body-sm)",
            fontFamily: "var(--font-mono)",
          } as const;

          return (
            <li key={index} style={target === null ? shared : undefined}>
              {target === null ? (
                content
              ) : (
                <button
                  type="button"
                  onClick={() => onGoTo?.(target)}
                  // O rótulo diz o destino, não "ir": quem ouve a lista precisa saber que este
                  // erro é do Complemento e não do enunciado antes de decidir clicar.
                  aria-label={`Ir para ${FIELD_LABEL[target.field]}, linha ${target.line}: ${diagnostic.message}`}
                  style={{
                    ...shared,
                    width: "100%",
                    background: "none",
                    border: 0,
                    padding: "2px 4px",
                    margin: "0 -4px",
                    borderRadius: "var(--radius-sm)",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {infos > 0 && (
        <p
          style={{
            margin: "4px 0 0",
            color: "var(--text-secondary)",
            fontSize: "var(--text-micro)",
          }}
        >
          + {infos} aviso(s) de espaçamento, na aba Log.
        </p>
      )}
    </div>
  );
}

function PdfView({
  outcome,
  saida,
  questionKey,
}: {
  readonly outcome: RenderOutcomeView;
  readonly saida: RenderAudience | null;
  readonly questionKey: string | undefined;
}) {
  const pdf = outcome.artifacts.find((artifact) => artifact.kind === "RENDER_PDF");
  if (!pdf) return <p style={{ color: "var(--text-secondary)" }}>Esta compilação não gerou PDF.</p>;

  const href = artifactUrl(outcome.jobId, pdf.name);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/*
        `Baixar` de verdade (protótipo, 1160), e não só o fallback do `<object>`.

        O link existia — dentro do `<object>`, que é onde ele **desaparece** assim que o navegador
        tem leitor de PDF, ou seja, sempre. Baixar era clicar com o botão direito no visualizador
        embutido e torcer pelo nome do arquivo.

        E o nome carrega a saída: dois PDFs da mesma questão na pasta de downloads com o mesmo
        nome são indistinguíveis exatamente quando a diferença importa — um tem o gabarito.
      */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
          marginBottom: "var(--space-2)",
        }}
      >
        <Button
          size="sm"
          variant="secondary"
          href={href}
          {...(saida !== null && questionKey !== undefined
            ? { download: downloadFileName(questionKey, saida, "pdf") }
            : { download: pdf.name })}
        >
          Baixar o PDF ({Math.round(pdf.sizeBytes / 1024)} KB)
        </Button>
        {saida !== null && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "var(--text-micro)",
              color: "var(--text-muted)",
            }}
          >
            saída {saida}
          </span>
        )}
      </div>

      {/* `<object>` e não `<iframe>`: o fallback fica dentro do elemento e aparece sozinho onde o
          navegador não tem leitor de PDF, sem precisar detectar nada. */}
      <object
        data={href}
        type="application/pdf"
        style={{ flex: 1, width: "100%", minHeight: "24rem", border: 0 }}
        aria-label="PDF compilado"
      >
        <a href={href}>Baixar o PDF ({Math.round(pdf.sizeBytes / 1024)} KB)</a>
      </object>
    </div>
  );
}

function PngView({ outcome }: { readonly outcome: RenderOutcomeView }) {
  const pages = outcome.artifacts.filter((artifact) => artifact.kind === "RENDER_PNG");
  if (pages.length === 0) {
    return <p style={{ color: "var(--text-secondary)" }}>Esta compilação não gerou imagem.</p>;
  }

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      {pages.map((page, index) => (
        <figure key={page.name} style={{ margin: 0 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- o artefato vem de rota
              própria com tamanho conhecido; o otimizador do Next não tem o que otimizar aqui. */}
          <img
            src={artifactUrl(outcome.jobId, page.name)}
            alt={`Página ${index + 1} compilada`}
            width={page.width ?? undefined}
            height={page.height ?? undefined}
            style={{
              maxWidth: "100%",
              height: "auto",
              border: "1px solid var(--border-default)",
              // O PNG do `pdftocairo` é transparente onde não há tinta; sem fundo, a página
              // inteira sumiria no tema escuro. `--surface-paper` é branco nos três temas.
              background: "var(--surface-paper)",
            }}
          />
          {pages.length > 1 && (
            <figcaption
              style={{
                color: "var(--text-secondary)",
                fontSize: "var(--text-micro)",
                marginTop: 4,
              }}
            >
              página {index + 1} de {pages.length}
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
}

function LogView({ outcome }: { readonly outcome: RenderOutcomeView }) {
  const log = outcome.stdout ?? "";
  if (log.trim() === "") {
    return <p style={{ color: "var(--text-secondary)" }}>Sem log para esta compilação.</p>;
  }
  return <Monospace text={log} />;
}

function SourceView({ latex }: { readonly latex: string }) {
  /** `null` enquanto ninguém copiou; a mensagem quando alguém copiou — ou quando não deu. */
  const [copied, setCopied] = useState<string | null>(null);

  const copy = useCallback(() => {
    // `navigator.clipboard` não existe fora de contexto seguro, e `http://` numa máquina que não
    // é `localhost` é exatamente o caso de quem abre isto pela rede local. Dizer o que aconteceu
    // é melhor que um botão que não faz nada.
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) {
      setCopied("O navegador não deu acesso à área de transferência aqui.");
      return;
    }

    void clipboard.writeText(latex).then(
      () => setCopied("LaTeX copiado."),
      () => setCopied("Não foi possível copiar."),
    );
  }, [latex]);

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
          margin: "0 0 var(--space-2)",
        }}
      >
        <p
          style={{
            margin: 0,
            color: "var(--text-secondary)",
            fontSize: "var(--text-micro)",
          }}
        >
          {/* O corpo, não o documento inteiro: o preâmbulo vem do perfil e tem 34 linhas que
              ninguém quer reler a cada compilação. */}
          O corpo enviado ao worker. O preâmbulo vem do perfil.
        </p>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {copied !== null && (
            <span
              // `status` e não `alert`: é confirmação de um gesto que a pessoa acabou de fazer, e
              // interromper a leitura para anunciá-la seria desproporcional.
              role="status"
              style={{ color: "var(--text-secondary)", fontSize: "var(--text-micro)" }}
            >
              {copied}
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={copy}>
            Copiar LaTeX
          </Button>
        </div>
      </div>
      <Monospace text={latex} />
    </>
  );
}

function Monospace({ text }: { readonly text: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "var(--space-3)",
        background: "var(--surface-sunken)",
        borderRadius: "var(--radius-sm)",
        fontFamily: "var(--font-mono)",
        fontSize: "var(--text-body-sm)",
        lineHeight: 1.5,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        color: "var(--text-primary)",
      }}
    >
      {text}
    </pre>
  );
}
