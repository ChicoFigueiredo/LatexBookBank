/**
 * O `where` de "livro que aparece nesta biblioteca", montado sem tocar no cliente do banco
 * (mesmo motivo do `prisma-question-search-where`, #181: a condição testável sem conexão).
 *
 * Recebe o **alcance** já resolvido (`reachOf`, ADR 0024): a biblioteca e as que ela inclui. O
 * livro aparece quando a origem dele cai no alcance **ou** quando ele é compartilhado com alguma
 * biblioteca do alcance. É o critério único da estante, da busca e da montagem de prova — três
 * cópias dele divergiriam na primeira mudança.
 */
export function publicationsInReachWhere(reach: readonly string[]): Record<string, unknown> {
  const ids = [...reach];
  return {
    OR: [{ workspaceId: { in: ids } }, { shares: { some: { workspaceId: { in: ids } } } }],
  };
}
