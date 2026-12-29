import { describe, expect, it, vi } from 'vitest';
import { CLAUDE_BRIDGE_KEY, resolveClaudeBridgeEntry, type ClaudeBridgeDeps } from './claude-bridge';
import type { CompatCheck, VersionedCompat } from './pairing';

vi.mock('../../../../../foundation/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// The bundled table knows Claude up to 2.1.281; a newer CLI asks npm for the latest table in the background.
const BUNDLED: VersionedCompat = {
  compatVersion: '1.0.2',
  table: {
    schema: 1,
    bridges: {
      [CLAUDE_BRIDGE_KEY]: {
        package: '@gugu-acp/claude-agent-acp',
        cli: 'claude',
        releases: [{ version: '1.1.0', cliFrom: '2.1.281', verified: [{ cli: '2.1.281' }] }],
      },
    },
  },
};
const NEWER: VersionedCompat = { ...BUNDLED, compatVersion: '1.0.3' };

let caseNo = 0;
/** Deps whose cache is real state, so a second resolve reads what the first refresh wrote. */
function cliNewerThanTable(fetchLatestCompat: ClaudeBridgeDeps['fetchLatestCompat']) {
  let cache: { compat: VersionedCompat | null; lastCheck: CompatCheck | null } = { compat: null, lastCheck: null };
  const deps: ClaudeBridgeDeps = {
    probeCliVersion: async () => '2.1.290',
    readBundled: () => ({ bridgeVersion: '1.1.0', compat: BUNDLED }),
    fetchLatestCompat: vi.fn(fetchLatestCompat),
    readCache: () => cache,
    writeCache: async (_dir, data) => { cache = data; },
    installBridge: async () => { throw new Error('no install expected'); },
    exists: () => false,
    now: () => 1_000,
  };
  const cacheDir = `/cache/${++caseNo}/acp-bridges`;
  const resolve = async () => {
    await resolveClaudeBridgeEntry({ cliPath: '/bin/claude', env: {}, cacheDir, deps });
    await vi.waitFor(() => expect(deps.fetchLatestCompat).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0)); // let the background refresh settle
  };
  return { deps, resolve, cache: () => cache };
}

describe('Claude bridge compat refresh', () => {
  it('asks again on the next refresh after a failed fetch, without recording the check', async () => {
    const { deps, resolve, cache } = cliNewerThanTable(async () => { throw new Error('registry unreachable'); });
    await resolve();
    expect(cache().lastCheck).toBeNull();
    await resolve();
    expect(deps.fetchLatestCompat).toHaveBeenCalledTimes(2);
  });

  it('does not ask again for the same CLI version after a successful fetch', async () => {
    const { deps, resolve, cache } = cliNewerThanTable(async () => NEWER);
    await resolve();
    expect(cache()).toEqual({ compat: NEWER, lastCheck: { cli: '2.1.290', at: 1_000 } });
    await resolve();
    expect(deps.fetchLatestCompat).toHaveBeenCalledTimes(1);
  });
});
