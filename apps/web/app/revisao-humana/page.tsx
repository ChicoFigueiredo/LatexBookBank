import { describeHumanReviewWait } from "@modules/publications/domain/human-review";
import { readHumanReviewQueue } from "@modules/publications/infrastructure/prisma-human-review-queue";

import { HumanReviewScreen } from "./human-review-screen";

/**
 * A fila de revisão humana: os livros "Pronto Revisão Humana" de todas as bibliotecas, do que espera
 * há mais tempo ao mais recente.
 *
 * Server Component: o read model roda aqui, e a frase da espera ("há 3 dias") sai pronta — formatada
 * no cliente ela divergiria da hidratação na virada do dia.
 */
export const dynamic = "force-dynamic";

export default async function HumanReviewPage() {
  const queue = await readHumanReviewQueue();
  const agora = new Date();

  return (
    <HumanReviewScreen
      items={queue.map((item) => ({
        id: item.id,
        title: item.title,
        nickname: item.nickname,
        subtitle: item.subtitle,
        libraryName: item.libraryName,
        librarySlug: item.librarySlug,
        invalidCount: item.invalidCount,
        wait: describeHumanReviewWait(item.humanReviewReadyAt, agora),
      }))}
    />
  );
}
