import { eq, inArray } from 'drizzle-orm';
import { kvKeyPrefix } from './kv-key-prefix';
import { log } from '@main/lib/logger';
import { db, type DrizzleTx } from './client';
import { kv } from './schema';

export class KV<TSchema extends Record<string, unknown>> {
  constructor(private readonly namespace: string) {}

  private prefixed(key: string): string {
    return `${this.namespace}:${key}`;
  }

  async get<K extends keyof TSchema & string>(key: K): Promise<TSchema[K] | null> {
    const rows = await db
      .select({ value: kv.value })
      .from(kv)
      .where(eq(kv.key, this.prefixed(key)))
      .limit(1);

    const raw = rows[0]?.value;
    if (raw === undefined || raw === null) return null;

    try {
      return JSON.parse(raw) as TSchema[K];
    } catch {
      return null;
    }
  }

  /** Read a selected batch, preserving get's malformed/missing-value semantics. */
  async getMany<K extends keyof TSchema & string>(keys: readonly K[]): Promise<Map<K, TSchema[K]>> {
    const unique = [...new Set(keys)];
    const result = new Map<K, TSchema[K]>();
    if (!unique.length) return result;
    const byKey = new Map(unique.map(key => [this.prefixed(key), key]));
    const rows = await db.select({ key: kv.key, value: kv.value }).from(kv).where(inArray(kv.key, [...byKey.keys()]));
    for (const row of rows) {
      const key = byKey.get(row.key);
      if (key === undefined) continue;
      try { result.set(key, JSON.parse(row.value) as TSchema[K]); } catch { /* Same as get: malformed means absent. */ }
    }
    return result;
  }

  async set<K extends keyof TSchema & string>(key: K, value: TSchema[K]): Promise<void> {
    try {
      await this.write(key, value);
    } catch (e) {
      log.error('Failed to set KV', { key, value, error: e });
    }
  }

  async setOrThrow<K extends keyof TSchema & string>(key: K, value: TSchema[K]): Promise<void> {
    await this.write(key, value);
  }

  async del<K extends keyof TSchema & string>(key: K): Promise<void> {
    try {
      await this.delOrThrow(key);
    } catch (e) {
      log.error('Failed to delete KV', { key, error: e });
    }
  }

  async delOrThrow<K extends keyof TSchema & string>(key: K): Promise<void> {
    await db.delete(kv).where(eq(kv.key, this.prefixed(key)));
  }

  async clear(): Promise<void> {
    try {
      await db.delete(kv).where(kvKeyPrefix(`${this.namespace}:`));
    } catch (e) {
      log.error('Failed to clear KV', { namespace: this.namespace, error: e });
    }
  }

  async getAll(): Promise<Partial<TSchema>> {
    const rows = await db
      .select()
      .from(kv)
      .where(kvKeyPrefix(`${this.namespace}:`));
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      const shortKey = row.key.slice(this.namespace.length + 1);
      try {
        result[shortKey] = JSON.parse(row.value);
      } catch {
        // skip malformed entries
      }
    }
    return result as Partial<TSchema>;
  }

  /** Written with the caller's transaction. */
  setIn<K extends keyof TSchema & string>(tx: DrizzleTx, key: K, value: TSchema[K]): void {
    this.upsert(tx, key, value).run();
  }

  private async write<K extends keyof TSchema & string>(key: K, value: TSchema[K]): Promise<void> {
    await this.upsert(db, key, value);
  }

  private upsert<K extends keyof TSchema & string>(on: Pick<DrizzleTx, 'insert'>, key: K, value: TSchema[K]) {
    const row = { value: JSON.stringify(value), updatedAt: Date.now() };
    return on.insert(kv).values({ key: this.prefixed(key), ...row }).onConflictDoUpdate({ target: kv.key, set: row });
  }
}
