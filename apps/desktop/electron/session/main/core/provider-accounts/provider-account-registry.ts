import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppDb, DrizzleTx } from '@main/db/client';
import { providerAccounts, type ProviderAccountRow } from '@main/db/schema';
import type { ProviderAccountMeta } from './provider-account-meta';
import { log } from '@main/lib/logger';
import { compareAndSwapProviderSecret, nextProviderAccountUpdate, readProviderSecretGeneration } from './provider-secret-cas';

/** Meta payload without the schema version field, which the registry supplies. */
export type ProviderAccountMetaInput = Omit<ProviderAccountMeta, 'version'>;

export type ProviderAccount = {
  providerId: string;
  accountId: string;
  credentialRef: string;
  isDefault: boolean;
  meta: ProviderAccountMeta | null;
  createdAt: number;
  updatedAt: number;
};

type ProviderAccountUpsert = {
  providerId: string;
  accountId: string;
  /**
   * Secret material to store at the account's credentialRef. Omit to leave the
   * stored secret untouched (metadata-only update).
   */
  secret?: string;
  /** Replaces the stored meta when provided; omitted meta keeps the existing value. */
  meta?: ProviderAccountMetaInput;
  /** A new row is the provider's default when none is yet. `false` keeps a row out of that (a removal record is not a connection). */
  electDefault?: boolean;
  /**
   * Secret key override for accounts whose secret already lives at a released
   * key (e.g. GitHub's `github-account-token:<id>`) or in the password vault
   * (`vault:<id>`). Ignored when the account already exists: moving an existing
   * account's secret is `relocateSecret`.
   */
  credentialRef?: string;
};

type ProviderAccountUpsertResult = {
  account: ProviderAccount;
  status: 'created' | 'updated';
};

export type ProviderAccountSecretStore = {
  /** `site`: the host the account is on. The vault answers only with a credential kept for it. */
  getSecret(key: string, site: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  /** Stores that can read a secret with its sealed bytes and replace exactly those
   * bytes inside a database transaction (the app's encrypted store). */
  atomicSecretSnapshot?(db: AppDb | DrizzleTx, key: string): { sealed: string; secret: string } | null;
  atomicSecretCompareAndSwap?(db: AppDb, key: string, expectedSealed: string, replacement: string): Promise<(tx: DrizzleTx) => boolean>;
};

/** `vault:<credentialId>`: a secret kept in the person's password vault (a GitHub token, on a host that has one); any other ref is the app's own
 * encrypted store. The ref says where its secret lives; the registry never asks which provider it belongs to. */
export const vaultCredentialRef = (credentialId: string) => `vault:${credentialId}`;
export const vaultCredentialOf = (ref: string) => (ref.startsWith('vault:') ? ref.slice('vault:'.length) : null);

export function defaultCredentialRef(providerId: string, accountId: string): string {
  return `provider-credential:${providerId}:${accountId}`;
}

function toProviderAccount(row: ProviderAccountRow): ProviderAccount {
  return {
    providerId: row.providerId,
    accountId: row.accountId,
    credentialRef: row.credentialRef,
    isDefault: row.isDefault,
    meta: row.meta,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Account registry for external provider connections (GitHub, Linear, Jira, ...).
 *
 * Metadata lives in the `provider_accounts` table; secret material lives in the
 * encrypted secrets store behind each row's `credentialRef` and never in the
 * table itself. At most one account per provider is the default, enforced by a
 * partial unique index; a missing default self-heals to the oldest account.
 */
export class ProviderAccountRegistry {
  private readonly listeners = new Set<() => void>();

  /** Invalidations contain no account data or credentials. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try { listener(); }
      catch { log.warn('Provider account change observer failed'); }
    }
  }

  constructor(
    private readonly db: AppDb,
    private readonly secretStore: ProviderAccountSecretStore
  ) {}

  /** Metadata-only rename, merged with the latest row in one transaction. */
  async renameAccount(providerId: string, accountId: string, displayName: string): Promise<ProviderAccount> {
    const renamed = this.db.transaction((tx) => {
      const current = tx.select().from(providerAccounts)
        .where(and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.accountId, accountId))).get();
      if (!current) throw new Error('Account no longer exists');
      const meta: ProviderAccountMeta = { ...current.meta, version: '1', displayName };
      const updatedAt = nextProviderAccountUpdate(current.updatedAt, Date.now());
      tx.update(providerAccounts).set({ meta, updatedAt }).where(eq(providerAccounts.id, current.id)).run();
      return toProviderAccount({ ...current, meta, updatedAt });
    });
    this.changed();
    return renamed;
  }

  /** Merged with the latest row in one transaction, as a rename is. */
  async setCodexReportedPlan(accountId: string, codexReportedPlan: NonNullable<ProviderAccountMeta['codexReportedPlan']>): Promise<void> {
    this.db.transaction((tx) => {
      const current = tx.select().from(providerAccounts)
        .where(and(eq(providerAccounts.providerId, 'harness:codex'), eq(providerAccounts.accountId, accountId))).get();
      if (!current) throw new Error('Account no longer exists');
      const meta: ProviderAccountMeta = { ...current.meta, version: '1', codexReportedPlan };
      const updatedAt = nextProviderAccountUpdate(current.updatedAt, Date.now());
      tx.update(providerAccounts).set({ meta, updatedAt }).where(eq(providerAccounts.id, current.id)).run();
    });
    this.changed();
  }

  async upsertAccount(input: ProviderAccountUpsert): Promise<ProviderAccountUpsertResult> {
    const existing = await this.findRow(input.providerId, input.accountId);
    const credentialRef =
      existing?.credentialRef ??
      input.credentialRef ??
      defaultCredentialRef(input.providerId, input.accountId);

    if (input.secret !== undefined) {
      await this.secretStore.setSecret(credentialRef, input.secret);
    }

    const meta: ProviderAccountMeta | undefined =
      input.meta === undefined ? undefined : { version: '1', ...input.meta };

    const row = this.db.transaction((tx): ProviderAccountRow => {
      const now = Date.now();
      const current = tx
        .select()
        .from(providerAccounts)
        .where(
          and(
            eq(providerAccounts.providerId, input.providerId),
            eq(providerAccounts.accountId, input.accountId)
          )
        )
        .get();

      if (current) {
        const updatedAt = nextProviderAccountUpdate(current.updatedAt, now);
        tx.update(providerAccounts)
          .set({ updatedAt, ...(meta !== undefined ? { meta } : {}) })
          .where(eq(providerAccounts.id, current.id))
          .run();
        return { ...current, updatedAt, meta: meta !== undefined ? meta : current.meta };
      }

      const hasDefault = tx
        .select({ id: providerAccounts.id })
        .from(providerAccounts)
        .where(
          and(
            eq(providerAccounts.providerId, input.providerId),
            eq(providerAccounts.isDefault, true)
          )
        )
        .get();

      const inserted: ProviderAccountRow = {
        id: randomUUID(),
        providerId: input.providerId,
        accountId: input.accountId,
        credentialRef,
        isDefault: input.electDefault === false ? false : !hasDefault,
        meta: meta ?? null,
        createdAt: now,
        updatedAt: now,
      };
      tx.insert(providerAccounts).values(inserted).run();
      return inserted;
    });

    this.changed();
    return {
      account: toProviderAccount(row),
      status: existing ? 'updated' : 'created',
    };
  }

  async listAccounts(providerId: string): Promise<ProviderAccount[]> {
    const rows = await this.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.providerId, providerId))
      .orderBy(asc(providerAccounts.createdAt), asc(sql`rowid`));
    return rows.map(toProviderAccount);
  }

  /** Commit native Codex reference, aliases and default together; a prepared file operation can replay this. */
  async commitCodexNativeReference(input: {
    operationId: string; root: string; identity: string;
    expected: { accountId: string; updatedAt: number; isDefault: boolean }[];
    aliases: string[]; retained: { id: string; name: string }[]; defaultId: string;
  }): Promise<void> {
    const providerId = 'harness:codex';
    this.db.transaction(tx => {
      const current = tx.select().from(providerAccounts).where(eq(providerAccounts.providerId, providerId)).all();
      if (current.find(row => row.accountId === 'native')?.meta?.harnessConnection?.nativeOAuth?.operationId === input.operationId) return;
      if (current.length !== input.expected.length || input.expected.some(expected => !current.some(row =>
        row.accountId === expected.accountId && row.updatedAt === expected.updatedAt && row.isDefault === expected.isDefault))) {
        throw new Error('Codex connections changed during credential migration; retry after the current operation');
      }
      const now = Date.now();
      for (const item of input.retained) {
        if (current.some(row => row.accountId === item.id)) continue;
        tx.insert(providerAccounts).values({ id: randomUUID(), providerId, accountId: item.id,
          credentialRef: defaultCredentialRef(providerId, item.id), isDefault: false, createdAt: now, updatedAt: now,
          meta: { version: '1', displayName: item.name, harnessConnection: { kind: 'account' } } }).run();
      }
      for (const row of current) {
        if (row.accountId !== 'native' && !input.aliases.includes(row.accountId)) continue;
        const native = row.accountId === 'native';
        const meta: ProviderAccountMeta = { ...row.meta, version: '1', harnessConnection: {
          ...row.meta?.harnessConnection, kind: native ? 'native' : 'account',
          ...(native ? { nativeOAuth: { root: input.root, identity: input.identity, operationId: input.operationId } }
            : { migratedTo: 'native', removed: true }),
        } };
        tx.update(providerAccounts).set({ meta, updatedAt: nextProviderAccountUpdate(row.updatedAt, now) })
          .where(eq(providerAccounts.id, row.id)).run();
      }
      tx.update(providerAccounts).set({ isDefault: false }).where(eq(providerAccounts.providerId, providerId)).run();
      tx.update(providerAccounts).set({ isDefault: true })
        .where(and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.accountId, input.defaultId))).run();
    });
    this.changed();
  }

  /**
   * Resolve one account: by id when given, otherwise the provider's default
   * account. A missing or dangling default self-heals to the oldest account.
   */
  async getAccount(providerId: string, accountId?: string): Promise<ProviderAccount | null> {
    if (accountId) {
      const row = await this.findRow(providerId, accountId);
      return row ? toProviderAccount(row) : null;
    }
    const row = this.db.transaction((tx) => this.resolveDefaultRow(tx, providerId));
    return row ? toProviderAccount(row) : null;
  }

  async getDefaultAccountId(providerId: string): Promise<string | null> {
    const account = await this.getAccount(providerId);
    return account?.accountId ?? null;
  }

  /** Make an existing account the provider default. Returns null for unknown accounts. */
  async setDefaultAccount(providerId: string, accountId: string): Promise<ProviderAccount | null> {
    const row = this.db.transaction((tx) => {
      const target = tx
        .select()
        .from(providerAccounts)
        .where(
          and(
            eq(providerAccounts.providerId, providerId),
            eq(providerAccounts.accountId, accountId)
          )
        )
        .get();
      if (!target) return null;
      if (target.isDefault) return target;

      // Clear before set: the partial unique index rejects two defaults.
      tx.update(providerAccounts)
        .set({ isDefault: false })
        .where(
          and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.isDefault, true))
        )
        .run();
      tx.update(providerAccounts)
        .set({ isDefault: true })
        .where(eq(providerAccounts.id, target.id))
        .run();
      return { ...target, isDefault: true };
    });
    if (row) this.changed();
    return row ? toProviderAccount(row) : null;
  }

  /** The secret with the generation it was read at, for a later conditional
   * replacement. Null for a missing or platform-kept account. Stores without
   * transactional snapshots answer null, so their callers never replace blindly. */
  async resolveSecretGeneration(providerId: string, accountId: string): Promise<{ secret: string; generation: string } | null> {
    if (!this.secretStore.atomicSecretSnapshot) return null;
    return readProviderSecretGeneration(this.db, this.secretStore, providerId, accountId);
  }

  /** Replace the secret only if it is still the generation read before. */
  async compareAndSwapSecret(providerId: string, accountId: string, generation: string, replacement: string): Promise<boolean> {
    const swapped = await compareAndSwapProviderSecret(this.db, this.secretStore, providerId, accountId, generation, replacement);
    if (swapped) this.changed();
    return swapped;
  }

  /**
   * The account's secret now lives at `credentialRef` (written there by the caller): the row points at it in one write, then
   * the secret at the old ref goes. A failure before the write leaves the row on its old secret, intact.
   */
  async relocateSecret(providerId: string, accountId: string, credentialRef: string): Promise<void> {
    const previous = this.db.transaction((tx) => {
      const row = tx.select().from(providerAccounts)
        .where(and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.accountId, accountId))).get();
      if (!row) throw new Error('Account no longer exists');
      tx.update(providerAccounts).set({ credentialRef, updatedAt: nextProviderAccountUpdate(row.updatedAt) })
        .where(eq(providerAccounts.id, row.id)).run();
      return row.credentialRef;
    });
    try { if (previous !== credentialRef) await this.secretStore.deleteSecret(previous); }
    finally { this.changed(); }
  }

  /** Read the secret stored at the account's credentialRef. */
  async resolveSecret(providerId: string, accountId?: string): Promise<string | null> {
    const account = await this.getAccount(providerId, accountId);
    if (!account) return null;
    // An id is `<host>:<id at the host>` where the provider has hosts (GitHub); its meta says it plainly.
    return this.secretStore.getSecret(account.credentialRef, account.meta?.host ?? account.accountId.split(':', 1)[0]!);
  }

  /**
   * Drop the stored secret while keeping the account row. For sources whose
   * token lives with another holder (the gh CLI), so an account that used to
   * carry a local copy stops carrying one. `deleteSecret` removes the row
   * without decrypting, so this never reaches for the OS keychain.
   */
  async clearSecret(providerId: string, accountId: string): Promise<void> {
    const account = await this.getAccount(providerId, accountId);
    if (!account) return;
    await this.secretStore.deleteSecret(account.credentialRef);
    this.changed();
  }

  /**
   * Remove one account and its secret. The secret goes first: when it cannot be removed the account stays listed and can be
   * removed again, never gone from the list with its secret kept. When the default account is removed, the oldest surviving
   * account is promoted in the same transaction. Returns the removed account, or null if it did not exist.
   */
  async removeAccount(providerId: string, accountId: string): Promise<ProviderAccount | null> {
    const existing = await this.findRow(providerId, accountId);
    if (!existing) return null;
    await this.secretStore.deleteSecret(existing.credentialRef);
    const removed = this.db.transaction((tx) => {
      const target = tx
        .select()
        .from(providerAccounts)
        .where(
          and(
            eq(providerAccounts.providerId, providerId),
            eq(providerAccounts.accountId, accountId)
          )
        )
        .get();
      if (!target) return null;
      if (target.credentialRef !== existing.credentialRef) throw new Error('Account changed while it was being removed');

      tx.delete(providerAccounts).where(eq(providerAccounts.id, target.id)).run();
      if (target.isDefault) {
        this.promoteOldestAccount(tx, providerId);
      }
      return target;
    });

    this.changed();
    return removed && toProviderAccount(removed);
  }

  /**
   * Take a connection away but keep its row as a removal record (sessions bound to it, and discovery, still read the row).
   * The only place a soft removal is written: the record never keeps the connection's secret. The secret goes first, so a
   * failure here leaves a connection that is still listed (and can be removed again) rather than a removed one holding a key.
   */
  async retireAccount(providerId: string, accountId: string, meta: ProviderAccountMetaInput): Promise<ProviderAccount> {
    const existing = await this.findRow(providerId, accountId);
    if (!existing) throw new Error('Account no longer exists');
    await this.secretStore.deleteSecret(existing.credentialRef);
    return (await this.upsertAccount({ providerId, accountId, meta })).account;
  }

  /** Removal records written before they dropped the secret still hold it; drop it. A plain delete by key, no decryption. */
  async dropRetiredSecrets(): Promise<number> {
    const rows = this.db.select().from(providerAccounts).all()
      .filter((row) => row.meta?.customModel?.removed || row.meta?.harnessConnection?.removed);
    for (const row of rows) await this.secretStore.deleteSecret(row.credentialRef);
    return rows.length;
  }

  /** Remove every account (and secret) for a provider. */
  async removeAllAccounts(providerId: string): Promise<void> {
    for (const { accountId } of await this.listAccounts(providerId)) await this.removeAccount(providerId, accountId);
  }

  async isConfigured(providerId: string): Promise<boolean> {
    const row = await this.db
      .select({ id: providerAccounts.id })
      .from(providerAccounts)
      .where(eq(providerAccounts.providerId, providerId))
      .limit(1);
    return row.length > 0;
  }

  private async findRow(
    providerId: string,
    accountId: string
  ): Promise<ProviderAccountRow | undefined> {
    const rows = await this.db
      .select()
      .from(providerAccounts)
      .where(
        and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.accountId, accountId))
      )
      .limit(1);
    return rows[0];
  }

  /** Find the default row, self-healing a missing default to the oldest account. */
  private resolveDefaultRow(tx: DrizzleTx, providerId: string): ProviderAccountRow | undefined {
    const current = tx
      .select()
      .from(providerAccounts)
      .where(and(eq(providerAccounts.providerId, providerId), eq(providerAccounts.isDefault, true)))
      .get();
    if (current) return current;
    return this.promoteOldestAccount(tx, providerId);
  }

  private promoteOldestAccount(tx: DrizzleTx, providerId: string): ProviderAccountRow | undefined {
    const oldest = tx
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.providerId, providerId))
      // rowid tiebreak keeps "oldest" deterministic for same-millisecond inserts.
      .orderBy(asc(providerAccounts.createdAt), asc(sql`rowid`))
      .limit(1)
      .get();
    if (!oldest) return undefined;
    tx.update(providerAccounts)
      .set({ isDefault: true })
      .where(eq(providerAccounts.id, oldest.id))
      .run();
    return { ...oldest, isDefault: true };
  }
}
