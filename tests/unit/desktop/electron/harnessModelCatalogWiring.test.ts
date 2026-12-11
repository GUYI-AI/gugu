import { describe, expect, it, vi } from 'vitest';
import {
  CODEX_NATIVE_AUTH_BEARER, CODEX_NATIVE_AUTH_ENDPOINT, CODEX_NATIVE_AUTH_ROOT,
} from '@gugu/core/local/codex-native-auth.mjs';
import { isFresh } from '@main/core/agents/harness-model-catalog-cache-policy';
import { resolveInputsHash, setSpawnIdentityResolver } from '@main/core/agents/harness-model-catalog-identity';
import { wireHarnessModelCatalog } from '@main/core/agents/harness-model-catalog-wiring';

const resolved = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  configRootEnv: {} as Record<string, string>,
  account: 'fixture-account',
}));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ appSettings: {} }));
vi.mock('@main/core/agents/plugin-registry', () => ({
  getPlugin: () => ({ capabilities: { sessionBundle: {} } }),
}));
vi.mock('@main/core/acp/transport/local-acp-process-host', () => ({
  resolveLocalAcpSpawnContext: async () => ({
    cli: process.execPath, agentEnv: { ...resolved.env, ...resolved.configRootEnv },
    runContext: { cliVersion: '0.146.0', configRootEnv: resolved.configRootEnv,
      vendorKeyAccount: true, connectionId: resolved.account },
  }),
}));

describe('wired model catalog cache', () => {
  it('keeps a ready Codex entry across relay renewals but invalidates on effective config and connection changes', async () => {
    wireHarnessModelCatalog();
    const fingerprint = () => resolveInputsHash('codex', 'acp', '0.146.0');
    const initial = {
      OPENAI_BASE_URL: 'http://127.0.0.1:10101',
      [CODEX_NATIVE_AUTH_ENDPOINT]: 'http://127.0.0.1:10201',
      [CODEX_NATIVE_AUTH_BEARER]: 'synthetic-old-process',
      [CODEX_NATIVE_AUTH_ROOT]: '/synthetic/codex-native',
      CODEX_HOME: '/synthetic/codex-shell',
      SHELL_RANDOM: 'session-one',
    };
    resolved.env = { ...initial };
    resolved.configRootEnv = { PROVIDER_CONFIG_ROOT: '/synthetic/managed-a' };
    try {
      const inputsHash = await fingerprint();
      expect(inputsHash).toMatch(/^[0-9a-f]{16}$/);
      const cached = { inputsHash, probedAt: Date.now(), state: { kind: 'ready' as const, models: [], selected: null,
        efforts: [], selectedEffort: null, permissions: [], selectedPermission: null } };
      resolved.env = { ...initial, [CODEX_NATIVE_AUTH_ENDPOINT]: 'http://127.0.0.1:10202',
        [CODEX_NATIVE_AUTH_BEARER]: 'synthetic-new-process', SHELL_RANDOM: 'session-two' };
      expect(isFresh(cached, await fingerprint()), 'only the local relay and an unrelated shell variable changed').toBe(true);

      for (const key of ['OPENAI_BASE_URL', 'CODEX_HOME', CODEX_NATIVE_AUTH_ROOT]) {
        resolved.env[key] = '/synthetic/different-value';
        expect(isFresh(cached, await fingerprint()), key).toBe(false);
        resolved.env[key] = initial[key as keyof typeof initial];
      }
      resolved.configRootEnv.PROVIDER_CONFIG_ROOT = '/synthetic/managed-b';
      expect(isFresh(cached, await fingerprint()), 'host-selected config root').toBe(false);
      resolved.configRootEnv.PROVIDER_CONFIG_ROOT = '/synthetic/managed-a';
      resolved.account = 'another-fixture-account';
      expect(isFresh(cached, await fingerprint()), 'named key identity').toBe(false);
    } finally {
      setSpawnIdentityResolver(async () => null);
    }
  });
});
