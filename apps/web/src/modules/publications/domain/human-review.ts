/**
 * A espera de um livro "Pronto Revisão Humana", dita em palavras.
 *
 * Pura e sem relógio próprio: recebe o "agora" por parâmetro. A estante, a página do livro, a fila
 * global e a lista de bibliotecas dizem a mesma frase — "Pronto para o seu parecer desde
 * 11/12/2026 (há 3 dias)" — e uma frase escrita em quatro lugares é como ela passa a divergir
 * entre eles. O servidor monta o texto (formatar no cliente quebra a hidratação na virada do
 * minuto); o cliente só o monta de novo no instante em que o dono marca, depois de hidratado.
 */

export interface HumanReviewWait {
  /** O instante da marca, em ISO — o que ordena a fila e o que o "Desfazer" devolve. */
  readonly readyAt: string;
  /** `dd/mm/aaaa`, no fuso de Brasília: é o dia que o dono viu no calendário dele. */
  readonly date: string;
  /** Dias inteiros desde a marca. */
  readonly days: number;
  /** "hoje", "ontem" ou "há 3 dias". */
  readonly relative: string;
  /** "Pronto para o seu parecer desde 11/12/2026 (há 3 dias)" — o texto do chip e dos avisos. */
  readonly phrase: string;
}

const DAY = 24 * 60 * 60 * 1000;

const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "America/Sao_Paulo",
});

/** "hoje", "ontem", "há 3 dias" — o `relativeTime` do acervo mede em minutos; a fila mede em dias. */
const relativeDays = (days: number): string => {
  if (days <= 0) return "hoje";
  if (days === 1) return "ontem";
  return `há ${days} dias`;
};

export function describeHumanReviewWait(readyAt: Date, now: Date): HumanReviewWait {
  // Relógio adiantado, ou marca gravada neste segundo: nunca "há -1 dia".
  const days = Math.max(0, Math.floor((now.getTime() - readyAt.getTime()) / DAY));
  const date = dateFormat.format(readyAt);
  const relative = relativeDays(days);

  return {
    readyAt: readyAt.toISOString(),
    date,
    days,
    relative,
    phrase: `Pronto para o seu parecer desde ${date} (${relative})`,
  };
}

/** Do mais antigo ao mais novo: quem espera há mais tempo é o próximo da fila. */
export const byHumanReviewAge = (a: { readyAt: string }, b: { readyAt: string }): number =>
  a.readyAt < b.readyAt ? -1 : a.readyAt > b.readyAt ? 1 : 0;

/** "1 pronto" / "3 prontos" — o contador rosa da lista de bibliotecas. */
export const readyCountLabel = (count: number): string =>
  `${count} ${count === 1 ? "pronto" : "prontos"}`;
