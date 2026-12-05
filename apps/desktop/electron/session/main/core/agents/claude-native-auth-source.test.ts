import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ClaudeCredentialStore } from './claude-credential-store';
import { CLAUDE_TURN_BUDGET_MS, createClaudeNativeAuthority } from './claude-native-auth-source';

const log = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('@main/lib/logger', () => {
  const record = (...args: unknown[]) => { log.lines.push(JSON.stringify(args)); };
  return { log: { info: record, warn: record, error: record, debug: record } };
});

const NOW = 1_800_000_000_000;
const REFRESH = 'sk-ant-ort01-REFRESH-SECRET-6f1d0c9a7b';
const roots: string[] = [];
afterEach(async () => {
  log.lines.length = 0;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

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

async function location() {
  const root = await mkdtemp(join(tmpdir(), 'claude-native-'));
  roots.push(root);
  return { root, suffixed: true };
}

/** Every 8-character run of the refresh token: none may appear anywhere a failure is reported. */
function fragments(secret: string): string[] {
  return Array.from({ length: secret.length - 7 }, (_, index) => secret.slice(index, index + 8));
}

function reported(error: unknown): string {
  const parts: string[] = [];
  for (let current = error as { message?: unknown; stack?: unknown; cause?: unknown } | undefined; current; current = current.cause as typeof current) {
    parts.push(String(current.message ?? ''), String(current.stack ?? ''));
  }
  return parts.join('\n') + log.lines.join('\n');
}

it('hands out the current token without renewing it while it outlasts a turn', async () => {
  const store = memoryStore(credential('access-1', NOW + CLAUDE_TURN_BUDGET_MS + 60_000));
  const login = vi.fn();
  const access = createClaudeNativeAuthority({ location: await location(), store, login, now: () => NOW });
  expect(await access({ useToken: true })).toEqual({ accessToken: 'access-1', expiresAt: NOW + CLAUDE_TURN_BUDGET_MS + 60_000 });
  expect(login).not.toHaveBeenCalled();
});

it('renews through the official CLI in the person\'s root with a minimal environment', async () => {
  const where = await location();
  const store = memoryStore(credential('access-1', NOW + 60_000));
  const login = vi.fn(async (env: Record<string, string>) => {
    store.text = credential('access-2', NOW + 8 * 3_600_000);
    expect(Object.keys(env).sort()).toEqual(expect.arrayContaining(['CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH']));
    expect(env.CLAUDE_CONFIG_DIR).toBe(where.root);
    expect(env.CLAUDE_CODE_OAUTH_SCOPES).toBe('user:inference user:profile');
    expect(Object.keys(env).some((name) => name.startsWith('GUGU_') || name.startsWith('SUPABASE'))).toBe(false);
    return 0;
  });
  const access = createClaudeNativeAuthority({ location: where, store, login, now: () => NOW });
  expect(await access({ useToken: true })).toEqual({ accessToken: 'access-2', expiresAt: NOW + 8 * 3_600_000 });
  expect(login).toHaveBeenCalledOnce();
});

it('skips the renewal, without contending, while the person\'s own CLI holds the refresh lock', async () => {
  const where = await location();
  const { lockClaudeRefresh } = await import('./claude-auth-slot');
  const releaseTheirs = await lockClaudeRefresh(where.root, 0);
  try {
    const store = memoryStore(credential('access-1', NOW + 60_000));
    const login = vi.fn();
    const access = createClaudeNativeAuthority({ location: where, store, login, now: () => NOW });
    expect(await access({ useToken: true })).toEqual({ accessToken: 'access-1', expiresAt: NOW + 60_000 });
    expect(login).not.toHaveBeenCalled();
  } finally {
    await releaseTheirs();
  }
});

it.each([
  ['the CLI exits with an error', async () => 1],
  ['the CLI cannot start and its error names the token', async (env: Record<string, string>) => { throw new Error(`spawn failed with ${env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN}`); }],
  ['the CLI reports success but saves nothing', async () => 0],
])('a failed renewal never reports any part of the refresh token: %s', async (_case, login) => {
  const store = memoryStore(credential('access-1', NOW + 60_000));
  const access = createClaudeNativeAuthority({ location: await location(), store, login, now: () => NOW });
  const failure = await access({ useToken: true }).then(() => null, (error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  const text = reported(failure);
  for (const piece of fragments(REFRESH)) expect(text).not.toContain(piece);
});
