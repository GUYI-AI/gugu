import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { appSecrets, providerAccounts } from '@main/db/schema';
import { answerWindowKeys } from '../../../../account-process/window-keys-host';
import { HostLocaleStore, installHostLocaleStore } from '../../../../foundation/host-locale-store';
import { SecretUnreadableError } from '../../../../foundation/secrets/secret-unreadable';
import { installWindowKeys, type WindowKeyAnswer } from '../../../../foundation/secrets/window-keys';

/**
 * An account's process on a desktop: the person's secrets are sealed by the window's keychain, asked over the pipe the
 * process was started with. Real SQLite, stores and consumers, the process's real key-file cipher, and the window's real
 * answers; the system keychain behind them is a stand-in.
 */
const state = vi.hoisted(() => ({ fixture: null as unknown, logged: [] as unknown[] }));
vi.mock('@main/db/client', () => ({ get db() { return (state.fixture as FixtureDb).db; } }));
vi.mock('electron', async () => await import('../../../headless/electron-shim'));
vi.mock('@main/lib/logger', () => {
  const say = (...line: unknown[]) => void state.logged.push(line);
  return { log: { info: say, warn: say, error: say, debug: say } };
});

/** A provider that ends each refresh token as it gives the next one. */
const provider = vi.hoisted(() => ({ good: 'refresh-0', renewed: 0, during: (): unknown => undefined }));
vi.mock('../integrations/mcp-oauth-flow', async (original) => {
  const actual = await original<typeof import('../integrations/mcp-oauth-flow')>();
  return { ...actual, refreshMcpCredentials: async (current: { tokens: { refresh_token?: string } }) => {
    if (current.tokens.refresh_token !== provider.good) throw new actual.McpReauthorizationRequiredError();
    provider.good = `refresh-${++provider.renewed}`;
    await provider.during();
    return { ...current, tokens: { ...current.tokens, access_token: `access-${provider.renewed}`, refresh_token: provider.good }, obtainedAt: Date.now() };
  } };
});

const home = mkdtempSync(join(tmpdir(), 'gugu-window-keys-'));
vi.stubEnv('GUGU_TASK_HOST_USER_DATA', home);
vi.stubEnv('GUGU_SERVER_MODE', '1');
vi.stubEnv('CODEX_HOME', home);
vi.stubEnv('CLAUDE_CONFIG_DIR', home);
installHostLocaleStore(new HostLocaleStore(() => ['en-US']));
const fixture = await openFixture('empty');
state.fixture = fixture;
const { db } = fixture;

const SEALED_BY_SYSTEM = 'system:';
const keychain = {
  available: true, backend: 'gnome_libsecret', silent: false, asked: [] as string[],
  /** What happens between the next question and its answer. */
  meanwhile: undefined as (() => Promise<unknown>) | undefined,
  isEncryptionAvailable: () => keychain.available,
  getSelectedStorageBackend: () => keychain.backend as never,
  encryptString: (text: string) => Buffer.from(SEALED_BY_SYSTEM + [...text].reverse().join('')),
  decryptString: (sealed: Buffer) => {
    if (!sealed.toString().startsWith(SEALED_BY_SYSTEM)) throw new Error('Error while decrypting the ciphertext');
    return [...sealed.toString().slice(SEALED_BY_SYSTEM.length)].reverse().join('');
  },
};
const answer = answerWindowKeys(keychain);
const pipe = installWindowKeys((line) => {
  const { id, method, value: asked } = JSON.parse(line) as { id: string; method: string; value: string };
  keychain.asked.push(method);
  if (keychain.silent) return;
  const said = (value: WindowKeyAnswer) => pipe.answered(JSON.parse(JSON.stringify({ id, ...value })) as WindowKeyAnswer);
  const { meanwhile } = keychain;
  keychain.meanwhile = undefined;
  void Promise.resolve(meanwhile?.()).then(() => answer(method, asked)).then((result) => said({ result }), (error: Error) => said({ error: { name: error.name } }));
}, 60);

const keyFile = (await import('../../../headless/electron-shim')).safeStorage;
const { encryptedAppSecretsStore: store } = await import('./encrypted-app-secrets-store');
const { providerAccountRegistry: registry } = await import('../provider-accounts/provider-account-registry-instance');
const { integrationCredentialStore } = await import('../integrations/integration-credential-store-instance');
const { saveCustomModel, listCustomModels } = await import('../agents/custom-models');
const { createHarnessConnection } = await import('../agents/harness-connections');
const { forgetSignIn, saveSignIn, signInHeader } = await import('../mcp-library/sign-in');
const { mcpLibraryService } = await import('../mcp-library/service');
const { integrationConnectionService } = await import('../integrations/integration-connection-service');
const { GITHUB_PROVIDER_ID, upsertGitHubAccount } = await import('../github/accounts/github-accounts');
const { setAppHostWindowChannel } = await import('../apps/app-bridge-relay');
const { windowAnswers } = await import('../../../../sessionpage/window-answers');
const { answerWith } = await import('../../../../foundation/server/window-calls');

const SECRET = 'fixture-secret-0123456789WXYZ';
const URL_OF_MCP = 'https://docs.example.test/mcp';
const rows = () => db.select().from(appSecrets).all();
const bySystem = (sealed: string) => Buffer.from(sealed, 'base64').toString().startsWith(SEALED_BY_SYSTEM);
const sealedByKeyFile = (text: string) => keyFile.encryptString(text).toString('base64');
/** Puts what a Beta build's process left: the same rows, sealed with its own key file. */
const asEarlierBeta = () => {
  for (const row of rows()) db.update(appSecrets).set({ secret: sealedByKeyFile(keychain.decryptString(Buffer.from(row.secret, 'base64'))) }).where(eq(appSecrets.key, row.key)).run();
};
const model = { name: 'Relay', preset: null, endpoints: [{ protocol: 'openai-responses' as const, baseUrl: 'https://relay.example.test/v1' }], models: [{ id: 'm' }] };

beforeEach(() => {
  Object.assign(keychain, { available: true, backend: 'gnome_libsecret', silent: false, asked: [], meanwhile: undefined });
  db.delete(appSecrets).run();
  db.delete(providerAccounts).run();
});
afterAll(() => {
  const said = JSON.stringify(state.logged);
  fixture.close();
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  expect(said).not.toContain(SECRET);
});

describe.each<[string, () => Promise<() => Promise<unknown>>]>([
  ['a model key the person filled in', async () => { const saved = await saveCustomModel({ ...model, apiKey: SECRET, unverified: true }); return () => registry.resolveSecret('models:custom', saved.id); }],
  ...['kilocode', 'mimocode'].map((providerId): [string, () => Promise<() => Promise<unknown>>] => [`the ${providerId} key`, async () => {
    const saved = await createHarnessConnection({ providerId, kind: 'account', apiKey: SECRET, name: 'Work' });
    return () => registry.resolveSecret(`harness:${providerId}`, saved.id);
  }]),
  ['the web sign-in of an MCP connector', async () => {
    await saveSignIn('docs', { serverUrl: URL_OF_MCP, redirectUrl: 'http://127.0.0.1/callback', clientInformation: { client_id: 'c' },
      tokens: { access_token: SECRET, token_type: 'bearer', expires_in: 3600 }, obtainedAt: Date.now() } as never);
    return async () => (await signInHeader('docs', URL_OF_MCP)).replace('Bearer ', '');
  }],
  ['a mailbox connected on this computer', async () => {
    await integrationCredentialStore.upsertAccount('qq-mail', { accountId: 'box', credentials: { email: 'me@example.test', password: SECRET } });
    return async () => ((await integrationCredentialStore.getAccount('qq-mail', 'box'))?.credentials as { password: string }).password;
  }],
  ['a GitHub token kept outside the vault', async () => {
    await upsertGitHubAccount(registry, { accessToken: SECRET, credentialSource: 'emdash_oauth',
      providerAccount: { providerId: 'github', providerAccountId: '42', host: 'github.com', login: 'monalisa', avatarUrl: '' } }, null);
    return () => registry.resolveSecret(GITHUB_PROVIDER_ID, 'github.com:42');
  }],
])('%s', (_name, save) => {
  it('is sealed by the system, and read back through the window', async () => {
    const read = await save();
    expect(rows().map((row) => bySystem(row.secret))).toEqual([true]);
    await expect(read()).resolves.toBe(SECRET);
  });

  it('sealed by an earlier Beta is read at once, and sealed by the system from the next start on', async () => {
    const read = await save();
    asEarlierBeta();
    expect(rows().map((row) => bySystem(row.secret))).toEqual([false]);
    await expect(read()).resolves.toBe(SECRET);
    await store.resealByWindow();
    expect(rows().map((row) => bySystem(row.secret))).toEqual([true]);
    await expect(read()).resolves.toBe(SECRET);
  });

  it.each([
    ['a window that does not answer', { silent: true }, { silent: false }, 'SecretsAwayError'],
    ['a locked keychain', { available: false }, { available: true }, 'SecureStorageUnavailableError'],
  ])('is not lost to %s: the read fails, and the next one has it', async (_why, away, back, name) => {
    const read = await save(), kept = rows();
    Object.assign(keychain, away);
    await expect(read()).rejects.toMatchObject({ name });
    expect(rows()).toEqual(kept);
    Object.assign(keychain, back);
    await expect(read()).resolves.toBe(SECRET);
  });
});

it('tells a secret no key of this computer opens from one that is only out of reach', async () => {
  await store.setEncryptedSecret('damaged', Buffer.alloc(60).toString('base64'));
  await expect(store.getSecret('damaged')).rejects.toBeInstanceOf(SecretUnreadableError);
  keychain.silent = true;
  await expect(store.getSecret('damaged')).rejects.toThrow('The saved keys cannot be reached right now. Try again.');
});

it('shows a model whose key is out of reach as unreadable, never as one without a key', async () => {
  const saved = await saveCustomModel({ ...model, apiKey: SECRET, unverified: true });
  keychain.silent = true;
  expect((await listCustomModels()).find(({ id }) => id === saved.id)).toMatchObject({ keyUnreadable: true });
});

describe('sealing again what an earlier Beta sealed', () => {
  const put = (key: string, text: string) => db.insert(appSecrets).values({ key, secret: sealedByKeyFile(text) }).run();
  const sealedBySystem = () => rows().filter((row) => bySystem(row.secret)).length;

  it('cut short, goes on from there at the next start; every one of them opens throughout', async () => {
    for (const n of [1, 2, 3]) put(`k${n}`, `secret-${n}`);
    const seal = keychain.encryptString;
    let sealed = 0;
    keychain.encryptString = (text) => { sealed += 1; if (sealed === 2) keychain.silent = true; return seal(text); };
    try {
      const cut = store.resealByWindow();
      await vi.waitFor(() => expect(sealed).toBe(2));
      await cut;
    } finally { keychain.encryptString = seal; }
    expect(sealedBySystem()).toBeLessThan(3);
    keychain.silent = false;
    for (const n of [1, 2, 3]) await expect(store.getSecret(`k${n}`)).resolves.toBe(`secret-${n}`);
    await store.resealByWindow();
    expect(sealedBySystem()).toBe(3);
    for (const n of [1, 2, 3]) await expect(store.getSecret(`k${n}`)).resolves.toBe(`secret-${n}`);
  });

  it('leaves alone one the person changed or removed meanwhile, and asks nothing once all are done', async () => {
    put('changed', 'old'); put('removed', 'old');
    const seal = keychain.encryptString;
    let meanwhile = false;
    keychain.encryptString = (text) => {
      if (!meanwhile) { meanwhile = true; db.update(appSecrets).set({ secret: seal('new').toString('base64') }).where(eq(appSecrets.key, 'changed')).run(); db.delete(appSecrets).where(eq(appSecrets.key, 'removed')).run(); }
      return seal(text);
    };
    try { await store.resealByWindow(); } finally { keychain.encryptString = seal; }
    await expect(store.getSecret('changed')).resolves.toBe('new');
    await expect(store.getSecret('removed')).resolves.toBeNull();
    keychain.asked = [];
    await store.resealByWindow();
    expect(keychain.asked).toEqual([]);
  });

  it('keeps one whose new seal does not open again', async () => {
    put('kept', 'secret');
    const open = keychain.decryptString;
    keychain.decryptString = () => 'something else';
    try { await store.resealByWindow(); } finally { keychain.decryptString = open; }
    expect(sealedBySystem()).toBe(0);
    await expect(store.getSecret('kept')).resolves.toBe('secret');
  });

  it.each([['no keyring', { available: false }], ['a keyring that keeps plain text', { backend: 'basic_text' }]])('on a computer with %s keeps them readable, and refuses a new one as the window does', async (_name, how) => {
    if ('backend' in how && process.platform !== 'linux') return;
    put('kept', 'secret');
    Object.assign(keychain, how);
    await store.resealByWindow();
    await expect(store.getSecret('kept')).resolves.toBe('secret');
    await expect(store.setSecret('new', 'value')).rejects.toMatchObject({ name: 'SecureStorageUnavailableError' });
    await expect(store.setSecret('kept', 'value')).rejects.toMatchObject({ name: 'SecureStorageUnavailableError' });
    await expect(store.getSecret('kept')).resolves.toBe('secret');
  });
});

describe.each([['an MCP connector of the library', 'library'], ['a connection', 'connection']] as const)('renewing the sign-in of %s', (_name, kind) => {
  const KEPT_AT = 'notion';
  const expired = { serverUrl: URL_OF_MCP, redirectUrl: 'http://127.0.0.1/callback', clientInformation: { client_id: 'c' },
    tokens: { access_token: 'access-0', refresh_token: 'refresh-0', token_type: 'bearer', expires_in: 3600 }, obtainedAt: 1 };
  const save = (signIn: object) => kind === 'library' ? saveSignIn('docs', signIn as never)
    : integrationCredentialStore.upsertAccount(KEPT_AT, { accountId: 'me', credentials: { ...signIn } as never });
  const remove = () => kind === 'library' ? forgetSignIn('docs') : integrationCredentialStore.delete(KEPT_AT, 'me');
  const use = async () => kind === 'library' ? (await signInHeader('docs', URL_OF_MCP)).replace('Bearer ', '')
    : ((await integrationConnectionService.getFreshAccount(KEPT_AT, 'me'))?.credentials as { tokens: { access_token: string } } | undefined)?.tokens.access_token;
  /** What the next start of the app would find. */
  const saved = async () => JSON.stringify((await Promise.all(rows().map((row) => store.openSealed(row.secret)))).map((text) => (JSON.parse(text) as typeof expired).tokens.access_token));
  let encrypt: ReturnType<typeof vi.spyOn> | undefined;
  beforeEach(async () => {
    Object.assign(provider, { good: 'refresh-0', renewed: 0, during: () => undefined });
    await save(expired);
    asEarlierBeta();
  });
  afterEach(() => { encrypt?.mockRestore(); });
  const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  /** The next one renewed runs out at once, and the first try to save it fails. */
  const oneNotSaved = async () => {
    await save({ ...expired, tokens: { ...expired.tokens, expires_in: 1 } });
    provider.during = () => { encrypt = vi.spyOn(keychain, 'encryptString').mockImplementationOnce(() => { throw new Error('the keychain went away'); }); };
    await expect(use()).resolves.toBe('access-1');
    await expect(saved()).resolves.toBe('["access-0"]');
    keychain.asked = [];
  };

  it('does not start without a system keychain, says so, and goes on once there is one', async () => {
    const before = rows();
    keychain.available = false;
    await expect(use()).rejects.toThrow('This computer has no system keyring, so keys and sign-ins cannot be saved.');
    if (kind === 'connection') {
      await expect(integrationConnectionService.checkConnection(KEPT_AT, {} as never, 'me')).resolves.toMatchObject({ connected: false, errorType: 'secure_storage_unavailable' });
    }
    expect([provider.renewed, rows()]).toEqual([0, before]);
    keychain.available = true;
    await expect(use()).resolves.toBe('access-1');
    await expect(saved()).resolves.toBe('["access-1"]');
  });

  it('does not start while the window does not answer, and goes on once it does', async () => {
    const before = rows();
    keychain.silent = true;
    await expect(use()).rejects.toThrow('The saved keys cannot be reached right now. Try again.');
    expect([provider.renewed, rows()]).toEqual([0, before]);
    keychain.silent = false;
    await expect(use()).resolves.toBe('access-1');
    await expect(saved()).resolves.toBe('["access-1"]');
  });

  it('one that did not save is used from memory, not renewed again, and saved as soon as it can be', async () => {
    provider.during = () => { encrypt = vi.spyOn(keychain, 'encryptString').mockImplementation(() => { throw new Error('the keychain went away'); }); };
    await expect(use()).resolves.toBe('access-1');
    await expect(use()).resolves.toBe('access-1');
    expect(provider.renewed).toBe(1);
    await expect(saved()).resolves.toBe('["access-0"]');
    encrypt!.mockRestore();
    await vi.waitFor(async () => expect(await saved()).toBe('["access-1"]'), { timeout: 5_000 });
    await expect(use()).resolves.toBe('access-1');
    expect(provider.renewed).toBe(1);
  });

  it('one that did not save gives way to the person signing in again, and to removing it', async () => {
    provider.during = () => { encrypt = vi.spyOn(keychain, 'encryptString').mockImplementationOnce(() => { throw new Error('the keychain went away'); }); };
    await expect(use()).resolves.toBe('access-1');
    await save({ ...expired, tokens: { ...expired.tokens, access_token: 'signed-in-again' }, obtainedAt: Date.now() });
    await expect(use()).resolves.toBe('signed-in-again');
    await pause(1_200);
    await expect(saved()).resolves.toBe('["signed-in-again"]');
    await remove();
    expect(rows()).toEqual([]);
  });

  it('one that did not save is not saved over the next one, asked for before the save is tried again', async () => {
    await oneNotSaved();
    provider.during = () => pause(1_300);
    await expect(use()).resolves.toBe('access-2');
    await expect(saved()).resolves.toBe('["access-2"]');
    provider.during = () => undefined;
    await expect(use()).resolves.toBe('access-3');
  });

  it('one that did not save is not saved over the next one, asked for while the save is tried again', async () => {
    await oneNotSaved();
    let answered = () => {};
    keychain.meanwhile = () => new Promise<void>((resolve) => { answered = resolve; });
    await vi.waitFor(() => expect(keychain.asked).not.toEqual([]), { timeout: 3_000, interval: 1 });
    provider.during = () => pause(40);
    setTimeout(() => answered(), 20);
    await expect(use()).resolves.toBe('access-2');
    await expect(saved()).resolves.toBe('["access-2"]');
    provider.during = () => undefined;
    await expect(use()).resolves.toBe('access-3');
  });

  it.each([
    ['removes it', remove, '[]'],
    ['signs in again', () => save({ ...expired, tokens: { ...expired.tokens, access_token: 'signed-in-again' }, obtainedAt: Date.now() }), '["signed-in-again"]'],
  ] as const)('gives way when the person %s while the system seals it', async (_what, act, left) => {
    provider.during = () => { keychain.meanwhile = act; };
    await use().catch(() => undefined);
    await expect(saved()).resolves.toBe(left);
  });

  it('is saved, on a second try too, where sealing the keys of an earlier Beta was cut short', async () => {
    db.insert(appSecrets).values({ key: 'another', secret: sealedByKeyFile(JSON.stringify(expired)) }).run();
    keychain.silent = true;
    await store.resealByWindow();
    keychain.silent = false;
    expect(rows().some((row) => bySystem(row.secret))).toBe(false);
    provider.during = () => { encrypt = vi.spyOn(keychain, 'encryptString').mockImplementationOnce(() => { throw new Error('the keychain went away'); }); };
    await expect(use()).resolves.toBe('access-1');
    await vi.waitFor(async () => expect(JSON.parse(await saved()) as string[]).toContain('access-1'), { timeout: 5_000 });
    // The next start goes on with the rest.
    await store.resealByWindow();
    expect(rows().every((row) => bySystem(row.secret))).toBe(true);
    expect((JSON.parse(await saved()) as string[]).sort()).toEqual(['access-0', 'access-1']);
  });

  it('is saved when the keys of an earlier Beta are being sealed by the system at the same moment', async () => {
    const [signIn] = rows();
    db.delete(appSecrets).run();
    for (let n = 0; n < 9; n += 1) db.insert(appSecrets).values({ key: `a-${n}`, secret: sealedByKeyFile(JSON.stringify(expired)) }).run();
    db.insert(appSecrets).values(signIn).run();
    const resealed = store.resealByWindow();
    // The provider answers only once that row is sealed anew.
    provider.during = () => resealed;
    await expect(use()).resolves.toBe('access-1');
    expect(rows().every((row) => bySystem(row.secret))).toBe(true);
    expect(JSON.parse(await saved()) as string[]).toContain('access-1');
  });
});

it('the check of a library connector says there is no keychain, not that the sign-in ran out', async () => {
  const at = Date.now();
  vi.spyOn(mcpLibraryService, 'list').mockResolvedValue([{ name: 'docs', url: URL_OF_MCP, transport: 'http', auth: 'oauth' } as never]);
  await saveSignIn('docs', { serverUrl: URL_OF_MCP, redirectUrl: 'http://127.0.0.1/callback', clientInformation: { client_id: 'c' },
    tokens: { access_token: 'a', refresh_token: 'refresh-0', token_type: 'bearer', expires_in: 1 }, obtainedAt: at - 60_000 } as never);
  asEarlierBeta();
  keychain.available = false;
  const said = await (mcpLibraryService as unknown as { checkSignedIn(server: object): Promise<unknown> }).checkSignedIn({ name: 'docs', url: URL_OF_MCP });
  expect(said).toMatchObject({ status: 'failed', failure: { said: expect.stringContaining('no system keyring') as string } });
});

describe('the window\'s answers', () => {
  it('come over the pipe alone: the link Apps and programs use has none of them', async () => {
    setAppHostWindowChannel(new Proxy({}, { get: () => () => () => undefined }) as never, { pushAppState() {}, pushContext() {} });
    for (const method of ['seal', 'open', 'keys'])
      await expect((async () => answerWith(windowAnswers, method, [SECRET], 'A'))()).rejects.toMatchObject({ code: 'unknown_method' });
  });

  it('over the link are taken back when it is lost where the window holds something for the account', () => {
    expect(Object.entries(windowAnswers).flatMap(([name, { gone }]) => gone ? [name] : []).sort()).toEqual(['appSurface', 'computerPage', 'password', 'resourceReadings', 'taskPage', 'taskPageLease']);
  });

  it('are to seal and to open, nothing else', async () => {
    for (const [method, value] of [['list', 'text'], ['constructor', 'text'], ['open', ['text']]] as const)
      await expect(answer(method, value)).rejects.toThrow('Not something the window does with its keys');
  });
});

it('once the pipe has ended, whoever waits is told at once and nothing more is asked', async () => {
  await store.setSecret('kept', 'secret');
  keychain.silent = true;
  const waiting = store.getSecret('kept');
  await vi.waitFor(() => expect(keychain.asked.at(-1)).toBe('open'));
  pipe.ended();
  await expect(waiting).rejects.toMatchObject({ name: 'SecretsAwayError' });
  keychain.asked = [];
  await expect(store.getSecret('kept')).rejects.toMatchObject({ name: 'SecretsAwayError' });
  expect(keychain.asked).toEqual([]);
});
