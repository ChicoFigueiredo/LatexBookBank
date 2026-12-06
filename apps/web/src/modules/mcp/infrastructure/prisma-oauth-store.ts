import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import type {
  ClaimResult,
  ClientRecord,
  ClientSource,
  GrantRecord,
  NewGrant,
  OAuthStore,
  RotateResult,
} from "../application/oauth-store";

/**
 * O `OAuthStore` sobre o Prisma.
 *
 * As duas operações que um segredo disputa — consumir o código e girar o refresh — são um
 * `updateMany` condicional cada: o banco decide o vencedor, e quem perde vê `count: 0`. Nada aqui
 * lê um segredo em claro; tudo chega já como hash.
 */

type ClientRow = {
  id: string;
  clientId: string;
  name: string;
  source: string;
  redirectUrisJson: string;
  updatedAt: Date;
};

function toClient(row: ClientRow): ClientRecord {
  let redirectUris: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.redirectUrisJson);
    if (Array.isArray(parsed)) redirectUris = parsed.filter((item) => typeof item === "string");
  } catch {
    // Lista ilegível vira vazia: o cliente deixa de ter para onde voltar, e nenhum pedido passa.
  }
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    source: row.source === "cimd" ? "cimd" : "dcr",
    redirectUris,
    updatedAt: row.updatedAt,
  };
}

const GRANT_SELECT = {
  id: true,
  accessExpiresAt: true,
  refreshExpiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
  client: { select: { clientId: true, name: true } },
} as const;

type GrantRow = {
  id: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  client: { clientId: string; name: string };
};

const toGrant = (row: GrantRow): GrantRecord => ({
  id: row.id,
  clientId: row.client.clientId,
  clientName: row.client.name,
  accessExpiresAt: row.accessExpiresAt,
  refreshExpiresAt: row.refreshExpiresAt,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
  createdAt: row.createdAt,
});

export class PrismaOAuthStore implements OAuthStore {
  async findClient(clientId: string): Promise<ClientRecord | null> {
    if (clientId === "" || clientId.length > 2048) return null;
    const row = await prisma.oAuthClient.findUnique({ where: { clientId } });
    return row === null ? null : toClient(row);
  }

  async saveClient(input: {
    readonly clientId: string;
    readonly name: string;
    readonly source: ClientSource;
    readonly redirectUris: readonly string[];
  }): Promise<ClientRecord> {
    const data = {
      name: input.name,
      source: input.source,
      redirectUrisJson: JSON.stringify(input.redirectUris),
    };
    const row = await prisma.oAuthClient.upsert({
      where: { clientId: input.clientId },
      create: { clientId: input.clientId, ...data },
      update: data,
    });
    return toClient(row);
  }

  countClientsCreatedSince(since: Date): Promise<number> {
    return prisma.oAuthClient.count({ where: { createdAt: { gt: since } } });
  }

  async deleteStaleClients(before: Date): Promise<void> {
    await prisma.oAuthClient.deleteMany({
      where: { source: "dcr", createdAt: { lt: before }, grants: { none: {} } },
    });
  }

  async createCode(input: {
    readonly clientRowId: string;
    readonly codeHash: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly expiresAt: Date;
  }): Promise<void> {
    await prisma.oAuthAuthorizationCode.create({
      data: {
        clientId: input.clientRowId,
        codeHash: input.codeHash,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        expiresAt: input.expiresAt,
      },
    });
  }

  async deleteExpiredCodes(now: Date): Promise<void> {
    await prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: now } } });
  }

  async claimCode(codeHash: string, now: Date): Promise<ClaimResult> {
    // O consumo é um único UPDATE condicional: de dois pedidos simultâneos com o mesmo código, só
    // um enxerga `usedAt` nulo e leva a contagem 1.
    const claimed = await prisma.oAuthAuthorizationCode.updateMany({
      where: { codeHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });

    const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash } });
    if (row === null) return { status: "invalid" };

    if (claimed.count === 1) {
      return {
        status: "claimed",
        clientRowId: row.clientId,
        redirectUri: row.redirectUri,
        codeChallenge: row.codeChallenge,
      };
    }
    // Já usado: é reuso. Vencido sem uso, ou ainda por usar com outro dono do UPDATE, é inválido.
    return row.usedAt !== null
      ? { status: "reused", grantId: row.grantId }
      : { status: "invalid" };
  }

  async createGrant(input: NewGrant): Promise<string> {
    return prisma.$transaction(async (tx) => {
      const grant = await tx.oAuthGrant.create({
        data: {
          clientId: input.clientRowId,
          accessTokenHash: input.accessHash,
          accessExpiresAt: input.accessExpiresAt,
          refreshTokenHash: input.refreshHash,
          refreshExpiresAt: input.refreshExpiresAt,
        },
        select: { id: true },
      });
      await tx.oAuthAuthorizationCode.update({
        where: { codeHash: input.codeHash },
        data: { grantId: grant.id },
      });
      return grant.id;
    });
  }

  async findGrantByAccessHash(hash: string): Promise<GrantRecord | null> {
    const row = await prisma.oAuthGrant.findUnique({
      where: { accessTokenHash: hash },
      select: GRANT_SELECT,
    });
    return row === null ? null : toGrant(row);
  }

  async findGrantByAnyTokenHash(hash: string): Promise<GrantRecord | null> {
    const row = await prisma.oAuthGrant.findFirst({
      where: {
        OR: [
          { accessTokenHash: hash },
          { refreshTokenHash: hash },
          { previousRefreshTokenHash: hash },
        ],
      },
      select: GRANT_SELECT,
    });
    return row === null ? null : toGrant(row);
  }

  async touchGrant(grantId: string, now: Date): Promise<void> {
    await prisma.oAuthGrant.updateMany({ where: { id: grantId }, data: { lastUsedAt: now } });
  }

  async rotateRefresh(input: {
    readonly clientId: string;
    readonly presentedHash: string;
    readonly accessHash: string;
    readonly accessExpiresAt: Date;
    readonly refreshHash: string;
    readonly refreshExpiresAt: Date;
    readonly now: Date;
  }): Promise<RotateResult> {
    const rotated = await prisma.oAuthGrant.updateMany({
      where: {
        refreshTokenHash: input.presentedHash,
        revokedAt: null,
        refreshExpiresAt: { gt: input.now },
        client: { clientId: input.clientId },
      },
      data: {
        previousRefreshTokenHash: input.presentedHash,
        refreshTokenHash: input.refreshHash,
        refreshExpiresAt: input.refreshExpiresAt,
        accessTokenHash: input.accessHash,
        accessExpiresAt: input.accessExpiresAt,
        lastUsedAt: input.now,
      },
    });
    if (rotated.count === 1) return { status: "rotated" };

    const replayed = await prisma.oAuthGrant.findFirst({
      where: { previousRefreshTokenHash: input.presentedHash, client: { clientId: input.clientId } },
      select: { id: true },
    });
    return replayed === null ? { status: "invalid" } : { status: "reused", grantId: replayed.id };
  }

  async revokeGrant(grantId: string, now: Date): Promise<void> {
    await prisma.oAuthGrant.updateMany({
      where: { id: grantId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async listActiveGrants(now: Date): Promise<readonly GrantRecord[]> {
    const rows = await prisma.oAuthGrant.findMany({
      where: { revokedAt: null, refreshExpiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      select: GRANT_SELECT,
    });
    return rows.map(toGrant);
  }
}
