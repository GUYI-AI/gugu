import { afterEach, expect, it, vi } from 'vitest';
import type { ClaudeCredentialStore } from './claude-credential-store';
import { CLAUDE_CLI_RENEW_WINDOW_MS, CLAUDE_TURN_BUDGET_MS, createClaudeNativeAuthority } from './claude-native-auth-source';

const log = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('@main/lib/logger', () => {
  const record = (...args: unknown[]) => { log.lines.push(JSON.stringify(args)); };
  return { log: { info: record, warn: record, error: record, debug: record } };
});

const NOW = 1_800_000_000_000;
const ACCESS = 'sk-ant-oat01-ACCESS-SECRET-1a2b3c4d5e';
const REFRESH = 'sk-ant-ort01-REFRESH-SECRET-6f1d0c9a7b';
const location = { root: '/person/.claude', suffixed: true };
afterEach(() => { log.lines.length = 0; });

function memoryStore(text: string): ClaudeCredentialStore & { text: string } {
  const store = {
    text,
    read: async () => store.text,
    write: async (_location: unknown, next: string) => { store.text = next; },
    updateExisting: async () => {},
  };
  return store;
}

const credential = (accessToken: string, expiresAt: number) => JSON.stringify({
  claudeAiOauth: { accessToken, refreshToken: REFRESH, expiresAt, scopes: ['user:inference', 'user:profile'] },
});

/** Every 8-character run of a secret: none may appear anywhere a failure is reported. */
const fragments = (secret: string) => Array.from({ length: secret.length - 7 }, (_, index) => secret.slice(index, index + 8));

function reported(error: unknown): string {
  const parts: string[] = [];
  for (let current = error as { message?: unknown; stack?: unknown; cause?: unknown } | undefined; current; current = current.cause as typeof current) {
    parts.push(String(current.message ?? ''), String(current.stack ?? ''));
  }
  return parts.join('\n') + log.lines.join('\n');
}

it('hands out the current token while it outlasts a turn, without running the CLI', async () => {
  const renew = vi.fn();
  const access = createClaudeNativeAuthority({ location, store: memoryStore(credential(ACCESS, NOW + CLAUDE_TURN_BUDGET_MS + 60_000)), renew, now: () => NOW });
  expect(await access({ useToken: true })).toEqual({ accessToken: ACCESS, expiresAt: NOW + CLAUDE_TURN_BUDGET_MS + 60_000 });
  expect(renew).not.toHaveBeenCalled();
});

it('keeps a short but valid token, without running the CLI, until the CLI itself would renew it', async () => {
  const renew = vi.fn();
  const left = CLAUDE_CLI_RENEW_WINDOW_MS + 60_000;
  const access = createClaudeNativeAuthority({ location, store: memoryStore(credential(ACCESS, NOW + left)), renew, now: () => NOW });
  expect(await access({ useToken: true })).toEqual({ accessToken: ACCESS, expiresAt: NOW + left });
  expect(renew).not.toHaveBeenCalled();
});

it('inside the CLI window, has the official CLI renew in the person\'s root with no credential in its environment', async () => {
  const store = memoryStore(credential(ACCESS, NOW + 60_000));
  const renew = vi.fn(async (env: Record<string, string>) => {
    expect(env.CLAUDE_CONFIG_DIR).toBe(location.root);
    const values = Object.values(env).join('\n');
    for (const piece of [...fragments(ACCESS), ...fragments(REFRESH)]) expect(values).not.toContain(piece);
    expect(Object.keys(env).some((name) => /TOKEN|KEY|SECRET|^GUGU_|^SUPABASE/.test(name))).toBe(false);
    store.text = credential('sk-ant-oat01-renewed', NOW + 8 * 3_600_000);
  });
  const access = createClaudeNativeAuthority({ location, store, renew, now: () => NOW });
  expect(await access({ useToken: true })).toEqual({ accessToken: 'sk-ant-oat01-renewed', expiresAt: NOW + 8 * 3_600_000 });
  expect(renew).toHaveBeenCalledOnce();
});

it.each([
  ['the CLI cannot start and its error names the tokens', async () => { throw new Error(`spawn failed: ${ACCESS} ${REFRESH}`); }],
  ['the CLI runs but renews nothing', async () => {}],
])('a failed renewal never reports any part of either token: %s', async (_case, renew) => {
  const access = createClaudeNativeAuthority({ location, store: memoryStore(credential(ACCESS, NOW + 60_000)), renew, now: () => NOW });
  const failure = await access({ useToken: true }).then(() => null, (error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  const text = reported(failure);
  for (const piece of [...fragments(ACCESS), ...fragments(REFRESH)]) expect(text).not.toContain(piece);
});
