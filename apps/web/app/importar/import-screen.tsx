"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Banner, Button, Callout, Field, Icon, Select } from "@/design-system";
import { describeConflict, formatCount } from "@modules/portability/domain/import-conflicts";
import { LBB_CARRIES, LBB_LEAVES } from "@modules/portability/domain/backup-scope";
import type {
  ImportArchiveResponse,
  ImportSimulationResponse,
} from "@modules/portability/application/import-contract";
import { importApi } from "@modules/portability/ui/import-client";
import { ApiError } from "@/shared/http/api-client";
import { formatarTamanho } from "@/shared/format/bytes";

import { useAcervoStyles } from "../acervo-styles";
import { useInfraStatus } from "../infra-status";
import { AppShell } from "../app-shell";

/**
 * Importar e exportar (protótipo, 1829–1888) — tela de sistema, no rail.
 *
 * O ensaio (`dryRun`) vem **antes** e é obrigatório: o import cria uma biblioteca nova e nunca
 * sobrescreve, mas ver o que vem dentro antes de gravar é a diferença entre importar o arquivo
 * certo e descobrir o engano depois.
 *
 * O que mudou nesta rodada não foi a tela: era o dado. `toRuntime` era chamado sem o índice do
 * destino, então a simulação respondia **zero conflitos em qualquer cenário** — e a tela dizia
 * isso. Agora que os conflitos existem de verdade, eles ganham o painel que o protótipo desenha:
 * nome do livro, quantas questões ele já tem aqui, quantas o arquivo traz, e a garantia de que
 * nada é sobrescrito sem escolha.
 */

/** As quatro células do protótipo, nesta ordem. `conflitos` é a única em warn. */
const CELULAS: readonly {
  readonly key: keyof ImportSimulationResponse["wouldCreate"];
  readonly label: string;
}[] = [
  { key: "publications", label: "livros" },
  { key: "questions", label: "questões" },
  { key: "assets", label: "arquivos" },
];

export interface ImportScreenProps {
  /** As bibliotecas do acervo — a exportação é por biblioteca, e escolher exige a lista. */
  readonly libraries: readonly { readonly id: string; readonly name: string }[];
  /** A biblioteca de onde a pessoa veio ("Adicionar livro"): o destino já escolhido do `.lbb` de livro. */
  readonly initialTarget?: string | null;
}

export function ImportScreen({ libraries, initialTarget = null }: ImportScreenProps) {
  useAcervoStyles();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportSimulationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<ImportArchiveResponse | null>(null);
  const [alvo, setAlvo] = useState(libraries[0]?.id ?? "");
  // O destino do `.lbb` de livro (ADR 0024): ele entra numa biblioteca que já existe.
  const [destino, setDestino] = useState(
    libraries.some((library) => library.id === initialTarget) ? (initialTarget as string) : (libraries[0]?.id ?? ""),
  );
  const isBook = preview?.manifest.scope === "book";

  const escolhida = libraries.find((library) => library.id === alvo) ?? libraries[0];
  const infra = useInfraStatus();

  const send = async (chosen: File, dryRun: boolean) => {
    setBusy(true);
    setError(null);

    try {
      // Gravar depois de ver conflitos leva o aceite: o servidor recusa sem ele (#270), e um
      // conflito que surja entre a simulação e a gravação volta como recusa, não passa calado.
      if (dryRun) setPreview(await importApi.simulate(chosen));
      else {
        setDone(
          await importApi.run(chosen, {
            acceptCollisions: (preview?.conflicts.length ?? 0) > 0,
            workspaceId: isBook ? destino : null,
          }),
        );
        router.refresh();
      }
    } catch (failure) {
      if (failure instanceof ApiError) {
        setError(failure.serverMessage ?? "Não deu para ler o arquivo.");
        setPreview(null);
      } else {
        setError("Não deu para falar com o servidor.");
      }
    } finally {
      setBusy(false);
    }
  };

  /** Abortar descarta a simulação, e não o arquivo escolhido: recomeçar é escolher de novo. */
  const abortar = () => {
    setPreview(null);
    setFile(null);
    if (input.current) input.current.value = "";
  };

  const conflitos = preview?.conflicts ?? [];

  return (
    <AppShell activeModule="importar" breadcrumb={[{ label: "Importar e exportar" }]}>
      <div className="lbb-acervo" style={{ maxWidth: "60rem" }}>
        <div className="lbb-greet">Sistema</div>
        <h1 className="lbb-greet-title">Importar e exportar</h1>

        {error && (
          <div style={{ marginTop: "var(--space-4)" }}>
            <Banner tone="danger" title="Importação recusada" onDismiss={() => setError(null)}>
              {error}
            </Banner>
          </div>
        )}

        {done ? (
          <div style={{ marginTop: "var(--space-5)" }}>
            <Callout tone="ok" title="Importação concluída">
              {done.manifest.scope === "book"
                ? `O livro entrou em “${libraries.find((library) => library.id === done.report.workspaceId)?.name ?? "biblioteca"}”.`
                : "A biblioteca foi criada. Ela aparece no Início e na lista de bibliotecas."}
              {done.report.references.restored > 0 && (
                <div style={{ marginTop: "var(--space-2)" }}>
                  {done.report.references.restored === 1
                    ? "1 compartilhamento ou inclusão refeito."
                    : `${formatCount(done.report.references.restored)} compartilhamentos e inclusões refeitos.`}
                </div>
              )}
              {/* O que o arquivo citava e este acervo não tem: dito, e não inventado. */}
              {done.report.references.missing.length > 0 && (
                <div style={{ marginTop: "var(--space-2)" }}>
                  Ficaram de fora, porque não existem aqui:
                  <ul style={{ margin: "4px 0 0", paddingLeft: "1.2em" }}>
                    {done.report.references.missing.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div style={{ marginTop: "var(--space-3)" }}>
                <Button variant="primary" size="sm" href="/bibliotecas">
                  Ver bibliotecas
                </Button>
              </div>
            </Callout>
          </div>
        ) : (
          <>
            <input
              ref={input}
              type="file"
              accept=".lbb,application/zip"
              style={{ display: "none" }}
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                setFile(chosen);
                setPreview(null);
                if (chosen) void send(chosen, true);
              }}
            />

            {/* As duas origens do protótipo, lado a lado e cada uma dizendo o que faz. */}
            <div className="lbb-port-origins">
              <Origem
                icon="library"
                title="Absorver livro do Calibre"
                desc="Cria um livro novo a partir de um livro já catalogado."
                href="/bibliotecas"
              />
              <Origem
                icon="download-cloud"
                title="Importar .lbb"
                desc="Uma biblioteca inteira, que entra como biblioteca nova, ou um livro só, que entra numa biblioteca sua — o arquivo diz qual."
                onClick={() => input.current?.click()}
              />
            </div>

            {preview && (
              <section className="lbb-dryrun">
                <header className="lbb-dryrun-head">
                  <Icon name="search" size={14} />
                  <strong>Simulação da importação (dry-run)</strong>
                  <span className="lbb-source-size">
                    {[file?.name, preview.sizeBytes ? formatarTamanho(preview.sizeBytes) : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </header>

                <div className="lbb-dryrun-grid">
                  {!isBook && <Celula valor={1} rotulo="biblioteca" />}
                  {CELULAS.map((celula) => (
                    <Celula
                      key={celula.key}
                      valor={preview.wouldCreate?.[celula.key] ?? 0}
                      rotulo={celula.label}
                    />
                  ))}
                  {/*
                    A quarta célula é a que decide, e é a única em warn. Zero conflitos também é
                    resposta — e agora é uma resposta verdadeira, o que não era o caso enquanto o
                    índice do destino não chegava ao `toRuntime`.
                  */}
                  <Celula valor={conflitos.length} rotulo="conflitos" tone="warn" />
                </div>

                {conflitos.map((conflito) => (
                  <div key={conflito.existingId} className="lbb-dryrun-conflict">
                    <Icon name="triangle-alert" size={14} />
                    <span style={{ flex: 1 }}>{describeConflict(conflito)}</span>
                  </div>
                ))}

                {/*
                  O `.lbb` de um livro não vira biblioteca: entra numa que já existe, e a pessoa
                  escolhe qual antes de gravar. Vinda de "Adicionar livro", a escolha já vem feita.
                */}
                {isBook && (
                  <div style={{ padding: "var(--space-3) var(--space-4) 0" }}>
                    <Field label="Entra na biblioteca">
                      <Select
                        value={destino}
                        onChange={(event) => setDestino(event.target.value)}
                        aria-label="Biblioteca onde o livro entra"
                      >
                        {libraries.map((library) => (
                          <option key={library.id} value={library.id}>
                            {library.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                )}

                <footer className="lbb-dryrun-foot">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={busy}
                    onClick={() => file && void send(file, false)}
                  >
                    {/*
                      O rótulo diz a política, e não só a ação: o import **nunca** sobrescreve —
                      cria uma biblioteca nova ao lado. "Importar" sozinho deixaria a pessoa
                      supondo o contrário justamente quando há conflito na tela.
                    */}
                    {conflitos.length > 0
                      ? "Importar (mantendo os dois)"
                      : isBook
                        ? "Importar livro"
                        : "Importar biblioteca"}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={abortar}>
                    Abortar
                  </Button>
                </footer>
              </section>
            )}

            <div className="lbb-port-cards">
              <section className="lbb-source">
                <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
                  Exportar
                </div>
                <p className="lbb-book-sub" style={{ margin: "8px 0 4px" }}>
                  Uma biblioteca inteira num único <code>.lbb</code>, que é também o backup — um
                  livro só se exporta pela página dele. Ele leva:
                </p>
                {/*
                  O que o arquivo leva, item por item (#269). "Uma biblioteca inteira" sozinho deixava
                  a pessoa supor o resto, e a v2 não levava figuras, provas nem histórico — a
                  descoberta seria na hora de restaurar.
                */}
                <ul className="lbb-book-sub" style={{ margin: "0 0 4px", paddingLeft: "1.2em" }}>
                  {LBB_CARRIES.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p className="lbb-book-sub" style={{ margin: "0 0 12px" }}>
                  {LBB_LEAVES}
                </p>

                {/*
                  Escolher e exportar, e não um botão por biblioteca.
                  
                  A primeira versão empilhava um botão para cada uma — com as 72 do banco real, o
                  cartão virou uma coluna de setenta e dois botões idênticos e o de backup ao lado
                  saiu da tela. Uma lista longa não é um menu de ações: é uma escolha, e escolha
                  tem controle próprio.
                */}
                {libraries.length === 0 ? (
                  <span className="lbb-source-size">Nenhuma biblioteca para exportar ainda.</span>
                ) : (
                  <>
                    <Field label="Biblioteca">
                      <Select
                        value={alvo}
                        onChange={(event) => setAlvo(event.target.value)}
                        aria-label="Biblioteca a exportar"
                      >
                        {libraries.map((library) => (
                          <option key={library.id} value={library.id}>
                            {library.name}
                          </option>
                        ))}
                      </Select>
                    </Field>

                    <div style={{ marginTop: "var(--space-3)" }}>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="download-cloud"
                        // Download de arquivo, não navegação: a rota devolve `Content-Disposition`,
                        // e o roteador do Next não tem o que fazer com isso.
                        href={`/api/workspaces/export?workspaceId=${alvo}`}
                      >
                        Exportar “{escolhida?.name ?? "biblioteca"}”
                      </Button>
                    </div>
                  </>
                )}
              </section>

              <section className="lbb-source">
                <div className="lbb-acervo-eyebrow" style={{ marginBottom: 0 }}>
                  Backup
                </div>
                {/*
                  O estado real, e não uma frase fixa nem o desenho do protótipo.

                  O backup **roda fora do app** — um serviço externo escreve `backup-status.json`
                  no `BACKUP_DESTINATION`, e o `collectDiagnostics` já o lia; era o Diagnóstico o
                  único lugar que sabia. Sem destino configurado a tela diz isso e diz o caminho
                  que funciona hoje. Configurado, ela diz quando foi o último — que é a única
                  informação que importa na hora em que alguém procura backup.
                */}
                <p className="lbb-book-sub" style={{ margin: "8px 0 12px" }}>
                  {infra === null
                    ? "Lendo o estado do backup…"
                    : infra.backup.health === "unconfigured"
                      ? "Backup automático não configurado. O .lbb exportado é a cópia — guarde um por biblioteca, fora deste computador, e ele volta por esta mesma tela."
                      : infra.backup.summary}
                </p>
                <p className="lbb-book-sub" style={{ margin: "0 0 12px" }}>
                  Cada backup é o mesmo <code>.lbb</code> da exportação, com tudo o que ela leva — e
                  abre o formato atual (v4) e o anterior (v3): um <code>.lbb</code> v1 ou v2 é
                  recusado, e o caminho é exportar de novo.
                </p>
                <span className="lbb-source-size">
                  {infra === null
                    ? "backup · verificando"
                    : infra.backup.health === "ok"
                      ? "backup automático · em dia"
                      : infra.backup.health === "unconfigured"
                        ? "backup automático · não configurado"
                        : "backup automático · precisa de atenção"}
                </span>
              </section>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

function Celula({
  valor,
  rotulo,
  tone,
}: {
  readonly valor: number;
  readonly rotulo: string;
  readonly tone?: "warn";
}) {
  return (
    <div className="lbb-dryrun-cell">
      <div className="lbb-dryrun-n" data-tone={valor > 0 ? tone : undefined}>
        {formatCount(valor)}
      </div>
      <div className="lbb-dryrun-label">{rotulo}</div>
    </div>
  );
}

function Origem({
  icon,
  title,
  desc,
  href,
  onClick,
}: {
  readonly icon: "library" | "download-cloud";
  readonly title: string;
  readonly desc: string;
  readonly href?: string;
  readonly onClick?: () => void;
}) {
  const conteudo = (
    <>
      <Icon name={icon} size={18} />
      <span className="lbb-port-title">{title}</span>
      <span className="lbb-pick-desc">{desc}</span>
    </>
  );

  return href ? (
    <a className="lbb-port-origin" href={href}>
      {conteudo}
    </a>
  ) : (
    <button type="button" className="lbb-port-origin" onClick={onClick}>
      {conteudo}
    </button>
  );
}
