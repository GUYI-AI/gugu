import { and, eq } from 'drizzle-orm';
import { safeStorage } from 'electron';
import { db as appDb, type AppDb, type DrizzleTx } from '@main/db/client';
import { appSecrets } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { openSecret, sealSecret } from '../../../../foundation/secrets/system-cipher';
import { windowKeys, type WindowKeys } from '../../../../foundation/secrets/window-keys';

export class EncryptedAppSecretsStore {
  private resealing: Promise<void> = Promise.resolve();

  constructor(
    private readonly db = appDb,
    private readonly safeStorageApi = safeStorage,
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  async getSecret(key: string): Promise<string | null> {
    const rows = await this.db
      .select({ secret: appSecrets.secret })
      .from(appSecrets)
      .where(eq(appSecrets.key, key))
      .limit(1);

    const secret = rows[0]?.secret;
    if (!secret) {
      return null;
    }

    return this.openSealed(secret);
  }

  /** The bytes as stored: part of the generation a later conditional write must still find. */
  sealedSecret(db: AppDb | DrizzleTx, key: string): string | null {
    return db.select({ secret: appSecrets.secret }).from(appSecrets).where(eq(appSecrets.key, key)).get()?.secret || null;
  }

  async openSealed(sealed: string): Promise<string> {
    const keys = windowKeys();
    return keys ? this.openByKeyFile(sealed) ?? keys('open', sealed) : openSecret(sealed, this.safeStorageApi, this.platform);
  }

  private async seal(secret: string): Promise<string> {
    const keys = windowKeys();
    return keys ? keys('seal', secret) : sealSecret(secret, this.safeStorageApi, this.platform);
  }

  /** What an account's process sealed itself in Beta builds up to 2026-12, with its key file; null for what the system sealed (the cipher checks). */
  private openByKeyFile(sealed: string): string | null {
    try { return this.safeStorageApi.decryptString(Buffer.from(sealed, 'base64')); } catch { return null; }
  }

  /**
   * An account's process, beside its start: each secret it sealed with its key file is sealed by the system instead, one
   * by one, and written only once the new one opens and if the row is still the one read. Both kinds open meanwhile. What
   * is left (no keychain here, a window that did not answer, the process killed) still opens with the file, and is tried
   * at the next start. Goes, with `openByKeyFile`, once no Beta before this one is upgraded from.
   */
  resealByWindow(): Promise<void> {
    const keys = windowKeys();
    return (this.resealing = keys ? this.reseal(keys) : Promise.resolve());
  }

  /**
   * Throws when a secret cannot be saved now. The reseal changes the bytes a conditional write looks for, so it ends first,
   * done or cut short; it runs once, at the start, so what it left keeps its bytes for as long as this process runs.
   */
  async readyToSave(): Promise<void> {
    await Promise.all([this.resealing, this.seal('ready')]);
  }

  private async reseal(keys: WindowKeys): Promise<void> {
    let left = 0;
    try {
      const own = this.db.select().from(appSecrets).all().flatMap(row => { const secret = this.openByKeyFile(row.secret); return secret === null ? [] : [{ row, secret }]; });
      left = own.length;
      for (const { row, secret } of own) {
        const sealed = await keys('seal', secret);
        if (await keys('open', sealed) !== secret) throw new Error('A secret the system sealed did not open again');
        this.db.update(appSecrets).set({ secret: sealed }).where(and(eq(appSecrets.key, row.key), eq(appSecrets.secret, row.secret))).run();
        left -= 1;
      }
    } catch (error) {
      log.warn('Some secrets stay sealed by the key file until the next start', { left, error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** Encrypt before entering SQLite; the returned write replaces only the exact
   * sealed bytes captured at the original read, inside the caller's transaction. */
  async atomicSecretCompareAndSwap(db: AppDb, key: string, expectedSealed: string, replacement: string): Promise<(tx: DrizzleTx) => boolean> {
    if (db !== this.db) throw new Error('Secret compare-and-swap needs this store\'s own database');
    const sealed = await this.seal(replacement);
    return (tx) => tx.update(appSecrets).set({ secret: sealed })
      .where(and(eq(appSecrets.key, key), eq(appSecrets.secret, expectedSealed))).run().changes === 1;
  }

  async setSecret(key: string, secret: string): Promise<void> {
    await this.setEncryptedSecret(key, await this.seal(secret));
  }

  async setEncryptedSecret(key: string, encryptedSecret: string): Promise<void> {
    await this.db
      .insert(appSecrets)
      .values({
        key: key,
        secret: encryptedSecret,
      })
      .onConflictDoUpdate({ target: appSecrets.key, set: { secret: encryptedSecret } })
      .execute();
  }

  async deleteSecret(key: string): Promise<void> {
    await this.db.delete(appSecrets).where(eq(appSecrets.key, key));
  }
}

export const encryptedAppSecretsStore = new EncryptedAppSecretsStore();
