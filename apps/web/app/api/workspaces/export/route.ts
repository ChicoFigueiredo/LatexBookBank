import { toPortable } from "@modules/portability/application/export-workspace";
import { writeArchive } from "@modules/portability/domain/portable-archive";
import {
  bookExportScope,
  readWorkspaceForExport,
} from "@modules/portability/infrastructure/prisma-workspace-source";
import { storage } from "@infrastructure/composition";
import { env } from "@/shared/config/env";
import { NextResponse } from "next/server";

import { toErrorResponse } from "../../http";

/**
 * Exporta um workspace como `.lbb`.
 *
 * O arquivo desce direto, sem passar pelo storage: um `.lbb` é um artefato que o usuário leva
 * embora, não um dado do sistema. Guardá-lo no servidor criaria uma segunda cópia do acervo que
 * ninguém pediu — e que envelheceria em silêncio.
 *
 * Ver spec §7 · issue #117.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    // `publicationId` faz o `.lbb` de um livro (ADR 0024); `withPair=0` deixa o par de fora.
    const publicationId = params.get("publicationId");
    const book =
      publicationId === null ? null : await bookExportScope(publicationId, params.get("withPair") !== "0");
    if (publicationId !== null && book === null) {
      return NextResponse.json(
        { error: "publication_not_found", message: "Este livro não existe." },
        { status: 404 },
      );
    }

    const workspaceId = book?.workspaceId ?? params.get("workspaceId");
    if (workspaceId === null) {
      return NextResponse.json(
        { error: "bad_request", message: "`workspaceId` ou `publicationId` é obrigatório." },
        { status: 400 },
      );
    }

    const files = storage();
    const source = await readWorkspaceForExport(
      workspaceId,
      files,
      book === null ? {} : { publicationIds: book.publicationIds },
    );

    if (source === null) {
      return NextResponse.json(
        { error: "workspace_not_found", message: "Esta biblioteca não existe." },
        { status: 404 },
      );
    }

    const archive = await writeArchive({
      scope: book === null ? "workspace" : "book",
      workspace: toPortable(source.workspace),
      assets: source.assets,
      appVersion: env().appVersion,
      exportedAt: new Date().toISOString(),
    });

    // O nome do arquivo: o slug da biblioteca, ou o título do livro sem o que o cabeçalho não aceita.
    const filename =
      book === null
        ? source.workspace.slug
        : book.title
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^A-Za-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
            .toLowerCase() || "livro";

    return new NextResponse(archive as unknown as BodyInit, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${filename}.lbb"`,
        /**
         * **O tamanho, para o navegador desenhar a barra** (#195).
         *
         * Sem este cabeçalho a resposta sai `chunked`, e o download aparece como "tamanho
         * desconhecido": sem barra, sem estimativa, e sem como distinguir um download lento de um
         * travado. Num acervo de 109 MB é a diferença entre esperar e desistir.
         *
         * O número é exato porque o arquivo já está inteiro em memória — não é estimativa. Isso é
         * também o limite honesto deste item: a **montagem** do zip acontece antes do primeiro
         * byte, e esse tempo continua silencioso. Mostrá-lo exigiria montar em fluxo, e o mesmo
         * escritor serve o backup (D32/D36) — duas montagens do mesmo formato divergiriam, e o
         * teste de round-trip existe justamente porque essa divergência é cara.
         */
        "content-length": String(archive.byteLength),
        // Assets que o banco declara e o storage não tem viajam no cabeçalho: o download não pode
        // carregar um relatório dentro do zip sem mudar o formato, e o silêncio seria pior.
        ...(source.missingAssets.length > 0
          ? { "x-lbb-missing-assets": String(source.missingAssets.length) }
          : {}),
      },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
