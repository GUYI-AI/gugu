import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { codexAuthIdentity, copyCodexUpgradeSignIn, type CodexAuthSlotPaths } from './codex-auth-slot';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'managed-account-migration-'));
  roots.push(path); return path;
}
async function put(root: string, file: string, text: string) {
  await mkdir(root, { recursive: true }); await writeFile(join(root, file), text);
}
function codexAuth(account: string, refresh: string) {
  const payload = Buffer.from(JSON.stringify({ sub: account, 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-workspace' } })).toString('base64url');
  return JSON.stringify({ tokens: { id_token: `header.${payload}.signature`, refresh_token: refresh } });
}
function codexPaths(root: string): CodexAuthSlotPaths {
  return { nativeRoot: join(root, 'terminal'), vaultRoot: (id) => join(root, 'vaults', id),
    liveStateFile: join(root, 'old-live.json') };
}

it('publishes concurrent Codex migration records with independent temporary files', async () => {
  const previous = codexPaths(await root());
  const managed = codexPaths(await root());
  const auth = { auth_mode: 'apikey', OPENAI_API_KEY: 'fixture-key' };
  await put(previous.nativeRoot, 'auth.json', JSON.stringify(auth));
  await put(managed.nativeRoot, 'auth.json', JSON.stringify(auth));

  vi.spyOn(Date, 'now').mockReturnValue(1000);
  const migrate = () => copyCodexUpgradeSignIn(previous, managed, 'native');
  expect(await Promise.allSettled([migrate(), migrate(), migrate()])).toEqual(
    Array.from({ length: 3 }, () => ({ status: 'fulfilled', value: 'api-key' })),
  );
  expect(JSON.parse(await readFile(managed.liveStateFile, 'utf8'))).toEqual({
    connectionId: 'native', identity: codexAuthIdentity(auth),
  });
});

it('never copies a Codex OAuth sign-in, even one whose identity is verified', async () => {
  const dir = await root(), old = codexPaths(dir);
  const account = codexAuth('gugu-a', 'a-current');
  const previous = { ...old, nativeRoot: old.vaultRoot('gugu-a') };
  const managed = { ...old, nativeRoot: join(dir, 'managed'), liveStateFile: join(dir, 'managed-live.json') };
  await put(previous.nativeRoot, 'auth.json', account);

  await expect(copyCodexUpgradeSignIn(previous, managed, 'gugu-a', 'unverified-identity')).resolves.toBe(false);
  await expect(copyCodexUpgradeSignIn(previous, managed, 'gugu-a', codexAuthIdentity(JSON.parse(account))!)).resolves.toBe(false);
  await expect(readFile(join(managed.nativeRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(previous.nativeRoot, 'auth.json'), 'utf8')).toBe(account);
});
