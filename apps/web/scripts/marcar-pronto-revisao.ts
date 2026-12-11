import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import {
  clearHumanReviewReady,
  markHumanReviewReady,
  PublicationNotFoundError,
} from "../src/modules/publications/application/manage-publications.ts";
import { PrismaPublicationRepository } from "../src/modules/publications/infrastructure/prisma-publication-repository.ts";

/**
 * Marca (ou desmarca) livros como "Pronto Revisão Humana": o agente terminou tudo no livro —
 * captura, aprovação, Conferência do Math Derive, revisão e conserto — e só falta o parecer do dono.
 *
 *     bun --conditions=react-server run scripts/marcar-pronto-revisao.ts <publicationId>...
 *     bun --conditions=react-server run scripts/marcar-pronto-revisao.ts <publicationId>... --desmarcar
 *
 * Imprime o título e o estado novo de cada livro. Idempotente: marcar de novo não move a data.
 * Um id que não existe é dito e pulado — os outros seguem —, e o código de saída vira 1.
 *
 * `--conditions=react-server` porque o banco mora atrás de `server-only`. O `DATABASE_URL` vem do
 * ambiente (ou do `.env.local`): confira para qual banco ele aponta antes de rodar.
 */

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const desmarcar = args.includes("--desmarcar");
  const ids = args.filter((arg) => !arg.startsWith("--"));

  const desconhecidas = args.filter((arg) => arg.startsWith("--") && arg !== "--desmarcar");
  if (desconhecidas.length > 0) throw new Error(`Opção desconhecida: ${desconhecidas.join(", ")}`);
  if (ids.length === 0) {
    throw new Error("Uso: marcar-pronto-revisao.ts <publicationId>... [--desmarcar]");
  }

  const deps = { publications: new PrismaPublicationRepository() };
  let falhas = 0;

  for (const id of ids) {
    try {
      const mark = desmarcar
        ? await clearHumanReviewReady(deps, id)
        : await markHumanReviewReady(deps, id, new Date());

      const estado = mark.humanReviewReadyAt
        ? `Pronto Revisão Humana (desde ${mark.humanReviewReadyAt.toISOString()})`
        : "sem a marca";
      console.log(`${mark.title} [${mark.id}]: ${estado}`);
    } catch (error) {
      if (!(error instanceof PublicationNotFoundError)) throw error;
      console.error(`${id}: livro não existe — pulado.`);
      falhas += 1;
    }
  }

  if (falhas > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
