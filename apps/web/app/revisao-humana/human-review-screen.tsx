"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { Button, EmptyState, Icon } from "@/design-system";
import {
  byHumanReviewAge,
  type HumanReviewWait,
} from "@modules/publications/domain/human-review";

import { useAcervoStyles } from "../acervo-styles";
import { AppShell } from "../app-shell";
import { useHumanReviewMarks } from "../human-review/use-human-review-marks";

/**
 * A fila de revisão humana — o dono dá o parecer livro a livro, e esta é a ordem.
 *
 * Cada linha diz o que decide a vez do livro: há quanto tempo ele espera, de qual biblioteca vem e
 * quantas questões ainda estão a revisar. Clicar abre o resumo do livro, onde está o botão que
 * encerra a espera; "Parecer dado" tira a marca daqui mesmo, para quem já deu o parecer lá fora.
 */

export interface QueueItem {
  readonly id: string;
  readonly title: string;
  readonly nickname: string | null;
  readonly subtitle: string | null;
  readonly libraryName: string;
  readonly librarySlug: string;
  readonly invalidCount: number;
  readonly wait: HumanReviewWait;
}

export function HumanReviewScreen({ items }: { readonly items: readonly QueueItem[] }) {
  useAcervoStyles();

  const marks = useHumanReviewMarks(
    useMemo(() => new Map(items.map((item) => [item.id, item.wait])), [items]),
  );

  /**
   * Os livros já vistos, mesmo depois de saírem da fila.
   *
   * Tirar a marca some com a linha na hora; "Desfazer" a traz de volta na hora, e para isso a
   * tela precisa ainda ter o título e a biblioteca dela. O servidor, depois do `refresh`, não manda
   * mais um livro que já não está na fila — então a tela guarda o que viu. O ajuste durante o
   * render é o jeito que o React documenta para "estado derivado de props".
   */
  const [vistos, setVistos] = useState(() => new Map(items.map((item) => [item.id, item])));
  if (items.some((item) => vistos.get(item.id) !== item)) {
    setVistos(new Map([...vistos, ...items.map((item) => [item.id, item] as const)]));
  }

  const linhas = [...vistos.values()]
    .flatMap((item) => {
      const wait = marks.waitOf(item.id);
      return wait ? [{ item, wait }] : [];
    })
    .sort((a, b) => byHumanReviewAge(a.wait, b.wait));

  const maisAntigo = linhas[0];

  return (
    <AppShell
      activeModule="revisao-humana"
      breadcrumb={[{ label: "Revisão humana" }]}
      actions={
        maisAntigo && (
          <Button
            size="sm"
            variant="primary"
            icon="arrow-right"
            href={`/publications/${maisAntigo.item.id}`}
          >
            Abrir o mais antigo
          </Button>
        )
      }
    >
      <div className="lbb-acervo lbb-acervo-wide">
        {/* O mesmo cabeçalho da estante, para o título cair no mesmo recuo da tabela. */}
        <div>
          <div className="lbb-greet">Produção</div>
          <h1 className="lbb-greet-title">Revisão humana</h1>
          <div className="lbb-card-meta" style={{ marginTop: 4 }}>
            {linhas.length === 0
              ? "A fila está vazia"
              : `${linhas.length} ${linhas.length === 1 ? "livro esperando" : "livros esperando"} o seu parecer · o mais antigo espera desde ${maisAntigo?.wait.date} (${maisAntigo?.wait.relative})`}
          </div>
        </div>

        {linhas.length === 0 ? (
          <div style={{ marginTop: "var(--space-4)" }}>
            <EmptyState
              icon="user-check"
              title="Nenhum livro esperando o seu parecer"
              description="Quando o agente terminar a captura, a aprovação, a Conferência e a revisão de um livro, ele aparece aqui, do que espera há mais tempo ao mais recente."
              action={
                <Button variant="secondary" icon="library" href="/bibliotecas">
                  Ver as bibliotecas
                </Button>
              }
            />
          </div>
        ) : (
          <div className="lbb-shelf lbb-queue" role="table" aria-label="Livros esperando o seu parecer">
            <div className="lbb-queue-row lbb-shelf-head" role="row">
              <span role="columnheader" style={{ textAlign: "right" }}>
                #
              </span>
              <span role="columnheader">Livro</span>
              <span role="columnheader" data-col="biblioteca">
                Biblioteca
              </span>
              <span role="columnheader">A revisar</span>
              <span role="columnheader">Esperando</span>
              <span role="columnheader" style={{ textAlign: "right" }}>
                Parecer
              </span>
            </div>

            {linhas.map(({ item, wait }, indice) => (
              <div key={item.id} className="lbb-queue-row" role="row">
                <span className="lbb-queue-pos" role="cell">
                  {indice + 1}
                </span>

                <span style={{ minWidth: 0 }} role="cell">
                  {/* O link cobre a linha inteira (`::after`), e o botão da última coluna fica
                      por cima dele: botão dentro de âncora é HTML inválido e navega antes de agir. */}
                  <Link className="lbb-queue-link" href={`/publications/${item.id}`}>
                    <span className="lbb-shelf-title">
                      <span>{item.title}</span>
                      {item.nickname && <span className="lbb-shelf-nick">{item.nickname}</span>}
                    </span>
                    {item.subtitle && <span className="lbb-shelf-sub">{item.subtitle}</span>}
                  </Link>
                </span>

                <span className="lbb-shelf-cell" data-col="biblioteca" role="cell">
                  {item.libraryName}
                </span>

                <span role="cell">
                  {item.invalidCount > 0 ? (
                    <span className="lbb-acervo-pill lbb-acervo-pill-icon" data-tone="warn">
                      <Icon name="triangle-alert" size={11} />
                      {item.invalidCount} a revisar
                    </span>
                  ) : (
                    <span className="lbb-shelf-cell">nenhuma</span>
                  )}
                </span>

                <span className="lbb-queue-wait" role="cell" title={wait.phrase}>
                  <span className="lbb-queue-wait-rel">{wait.relative}</span>
                  <span className="lbb-queue-wait-date">{wait.date}</span>
                </span>

                <span className="lbb-queue-action" role="cell">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="check"
                    aria-label={`Parecer dado — tirar a marca de “${item.title}”`}
                    onClick={() => marks.unmark(item.id, item.title)}
                  >
                    Parecer dado
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}

        {linhas.length > 0 && (
          <div className="lbb-shelf-hint">
            <Icon name="circle-help" size={13} />
            <span>
              Clique num livro para abrir o resumo. “Parecer dado” tira a marca; o aviso que
              aparece embaixo desfaz por alguns segundos (ou Ctrl+Z).
            </span>
          </div>
        )}
      </div>

      {marks.viewport}
    </AppShell>
  );
}
