"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { Icon, MenuButton } from "@/design-system";
import { readyCountLabel } from "@modules/publications/domain/human-review";

/**
 * O card de uma biblioteca, com o menu de ações ao lado.
 *
 * O menu fica **fora** do `<Link>`, não dentro dele. Botão aninhado em âncora é HTML inválido, e o
 * navegador reage de forma que não dá para consertar depois: clicar nos três pontos navega para a
 * biblioteca antes de o menu abrir. Daí o `slot` — a âncora cobre o card inteiro, o menu flutua
 * acima dela num canto que a âncora não ocupa.
 */

export interface LibraryCardProps {
  readonly href: string;
  readonly name: string;
  readonly meta: ReactNode;
  /** Quantos livros esperam o parecer do dono. `0` (ou ausente) não desenha nada. */
  readonly readyCount?: number;
  readonly onDelete: () => void;
}

export function LibraryCard({ href, name, meta, readyCount = 0, onDelete }: LibraryCardProps) {
  return (
    <div className="lbb-card-slot">
      <Link className="lbb-card" href={href}>
        <span className="lbb-card-title">
          <Icon name="library" />
          {name}
        </span>
        <span className="lbb-card-meta">{meta}</span>
        {/* O mesmo rosa e o mesmo ícone do chip da estante: a cor liga o número ao livro. */}
        {readyCount > 0 && (
          <span className="lbb-card-ready">
            <span
              className="lbb-acervo-pill lbb-acervo-pill-icon"
              data-tone="pink"
              title={`${readyCount === 1 ? "1 livro espera" : `${readyCount} livros esperam`} o seu parecer`}
            >
              <Icon name="user-check" size={11} />
              {readyCountLabel(readyCount)}
            </span>
          </span>
        )}
      </Link>

      <div className="lbb-card-actions">
        <MenuButton
          // O nome entra no rótulo porque a tela tem dezenas destes botões: "Ações" repetido
          // trinta vezes não diz a um leitor de tela qual biblioteca está sob o cursor.
          aria-label={`Ações da biblioteca ${name}`}
          groups={[[{ id: "delete", label: "Excluir", icon: "circle-x", tone: "danger", onSelect: onDelete }]]}
        />
      </div>
    </div>
  );
}
