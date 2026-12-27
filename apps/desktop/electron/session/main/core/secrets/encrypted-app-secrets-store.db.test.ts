import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';

vi.mock('@main/db/client', () => ({ db: null }));
vi.mock('electron', () => ({ safeStorage: null }));

const { EncryptedAppSecretsStore } = await import('./encrypted-app-secrets-store');
const { SecretUnreadableError } = await import('../../../../foundation/secrets/secret-unreadable');

let fixture: RegistryFixture;
let home: string;
beforeEach(async () => {
  fixture = await openRegistryFixture();
  home = mkdtempSync(join(tmpdir(), 'secret-store-'));
  vi.stubEnv('GUGU_TASK_HOST_USER_DATA', home);
});
afterEach(() => { vi.unstubAllEnvs(); fixture.close(); rmSync(home, { recursive: true, force: true }); });

/** An account process's own storage, as it starts: it reads the key file once. */
async function accountProcessStore() {
  vi.resetModules();
  const { safeStorage } = await import('../../../headless/electron-shim');
  return new EncryptedAppSecretsStore(fixture.db, safeStorage as never, 'darwin');
}

it('reads back what it sealed', async () => {
  await (await accountProcessStore()).setSecret('model', 'sk-live');
  expect(await (await accountProcessStore()).getSecret('model')).toBe('sk-live');
});

it('says a secret is unreadable once the key it was sealed with is gone', async () => {
  await (await accountProcessStore()).setSecret('model', 'sk-live');
  writeFileSync(join(home, 'task-host-secret.key'), randomBytes(32));
  const store = await accountProcessStore();
  await expect(store.getSecret('model')).rejects.toBeInstanceOf(SecretUnreadableError);
  await expect(store.openSealed(store.sealedSecret(fixture.db, 'model')!)).rejects.toBeInstanceOf(SecretUnreadableError);
});

it('says the same of bytes too short to be its own', async () => {
  const store = await accountProcessStore();
  await store.setEncryptedSecret('model', Buffer.alloc(19).toString('base64'));
  await expect(store.getSecret('model')).rejects.toBeInstanceOf(SecretUnreadableError);
});
