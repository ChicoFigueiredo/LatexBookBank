/**
 * O que o servidor de autorização precisa do banco (ADR 0015).
 *
 * Uma porta de fatos e de operações **atômicas**: consumir o código e girar o refresh são, cada uma,
 * um `UPDATE` condicional, porque de dois pedidos simultâneos com o mesmo segredo só um pode ganhar.
 * As decisões — o que fazer com o reuso, quais erros devolver — são dos casos de uso.
 */

export type ClientSource = "dcr" | "cimd";

export interface ClientRecord {
  /** A chave da linha, a que as outras tabelas referenciam. */
  readonly id: string;
  /** O `client_id` que o app apresenta. */
  readonly clientId: string;
  readonly name: string;
  readonly source: ClientSource;
  readonly redirectUris: readonly string[];
  readonly updatedAt: Date;
}

export interface GrantRecord {
  readonly id: string;
  readonly clientName: string;
  readonly clientId: string;
  readonly accessExpiresAt: Date;
  readonly refreshExpiresAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export type ClaimResult =
  | {
      readonly status: "claimed";
      readonly clientRowId: string;
      readonly redirectUri: string;
      readonly codeChallenge: string;
    }
  /** O código já foi trocado: quem o apresenta de novo é um segundo portador. */
  | { readonly status: "reused"; readonly grantId: string | null }
  | { readonly status: "invalid" };

export type RotateResult =
  | { readonly status: "rotated" }
  /** O refresh já foi girado: o de antes volta a aparecer, e só um portador roubado o teria. */
  | { readonly status: "reused"; readonly grantId: string }
  | { readonly status: "invalid" };

export interface NewGrant {
  readonly codeHash: string;
  readonly clientRowId: string;
  readonly accessHash: string;
  readonly accessExpiresAt: Date;
  readonly refreshHash: string;
  readonly refreshExpiresAt: Date;
}

export interface OAuthStore {
  findClient(clientId: string): Promise<ClientRecord | null>;
  /** Cria o cliente, ou atualiza nome e endereços do que já existe com o mesmo `client_id`. */
  saveClient(input: {
    readonly clientId: string;
    readonly name: string;
    readonly source: ClientSource;
    readonly redirectUris: readonly string[];
  }): Promise<ClientRecord>;
  countClientsCreatedSince(since: Date): Promise<number>;
  /** Apaga os registrados à toa: do registro dinâmico, antes de `before`, sem conexão nenhuma. */
  deleteStaleClients(before: Date): Promise<void>;

  createCode(input: {
    readonly clientRowId: string;
    readonly codeHash: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly expiresAt: Date;
  }): Promise<void>;
  deleteExpiredCodes(now: Date): Promise<void>;
  /** Consome o código, atomicamente: um `UPDATE … WHERE usedAt IS NULL AND expiresAt > now`. */
  claimCode(codeHash: string, now: Date): Promise<ClaimResult>;

  /** Cria a conexão e a amarra ao código que a abriu. */
  createGrant(input: NewGrant): Promise<string>;
  findGrantByAccessHash(hash: string): Promise<GrantRecord | null>;
  /** O token em qualquer dos três papéis: acesso, refresh vigente ou refresh anterior. */
  findGrantByAnyTokenHash(hash: string): Promise<GrantRecord | null>;
  touchGrant(grantId: string, now: Date): Promise<void>;
  rotateRefresh(input: {
    readonly clientId: string;
    readonly presentedHash: string;
    readonly accessHash: string;
    readonly accessExpiresAt: Date;
    readonly refreshHash: string;
    readonly refreshExpiresAt: Date;
    readonly now: Date;
  }): Promise<RotateResult>;
  revokeGrant(grantId: string, now: Date): Promise<void>;
  /** As conexões vivas: não revogadas e com o refresh ainda válido. */
  listActiveGrants(now: Date): Promise<readonly GrantRecord[]>;
}
