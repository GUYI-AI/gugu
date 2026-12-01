import { describe, expect, it, vi } from 'vitest';
import type { AgentAdapterStatus } from '@shared/core/agents/agent-payload';
import { cachedAdapterEntry, ensurePairedAdapter, resolvePairedAdapterEntry, type PairedAdapterDeps, type PairedAdapterSpec } from './paired-adapter';
import type { VersionedCompat } from './pairing';

const CELL = 'claude-agent-acp-v2';
const PACKAGE = '@gugu-acp/claude-agent-acp';
const CACHE = '/home/u/.gugu/acp-bridges';

const compat = (compatVersion: string, releases: Array<[version: string, cliFrom: string, verified?: string]>): VersionedCompat => ({
  compatVersion,
  table: {
    schema: 1,
    bridges: {
      [CELL]: {
        package: PACKAGE,
        cli: 'claude',
        releases: releases.map(([version, cliFrom, verified]) => ({ version, cliFrom, verified: [{ cli: verified ?? cliFrom }] })),
      },
    },
  },
});

const TABLE = compat('1.0.22', [['1.6.2', '2.1.293', '2.1.312'], ['1.7.3', '2.1.322', '2.1.332']]);

const bundledSpec = (overrides: Partial<PairedAdapterSpec> = {}): PairedAdapterSpec => ({
  providerId: 'claude', cell: CELL, entry: 'dist/index.js', bundledAlias: '@agentclientprotocol/claude-agent-acp', ...overrides,
});

function fakeDeps(opts: { cli: string | null; files?: string[]; install?: () => Promise<void>; bundled?: string; fetched?: VersionedCompat }) {
  const files = new Set(opts.files ?? []);
  const deps: PairedAdapterDeps & { installs: string[]; fetches: number } = {
    installs: [],
    fetches: 0,
    probeCliVersion: async () => opts.cli,
    readBundledCompat: () => TABLE,
    readBundledVersion: () => opts.bundled ?? '1.7.3',
    fetchLatestCompat: async () => {
      deps.fetches += 1;
      return opts.fetched ?? TABLE;
    },
    readCache: () => ({ compat: null, lastCheck: null }),
    writeCache: () => {},
    installAdapter: async (spec, destDir) => {
      deps.installs.push(spec);
      await (opts.install?.() ?? Promise.resolve());
      files.add(`${destDir}/node_modules/${PACKAGE}/dist/index.js`);
    },
    exists: (path) => files.has(path),
    now: () => 0,
  };
  return deps;
}

function recorder() {
  const seen: AgentAdapterStatus[] = [];
  return { seen, report: (status: AgentAdapterStatus) => { seen.push(status); } };
}

describe('paired adapter', () => {
  it('keeps the cache layout Claude already wrote (`<cell>@<version>`), so existing downloads are reused', () => {
    expect(cachedAdapterEntry(CACHE, CELL, PACKAGE, '1.6.2', 'dist/index.js'))
      .toBe(`${CACHE}/${CELL}@1.6.2/node_modules/@gugu-acp/claude-agent-acp/dist/index.js`);
  });

  it('uses the bundled adapter when it is the paired release', async () => {
    const { seen, report } = recorder();
    const entry = await resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps: fakeDeps({ cli: '2.1.330' }), report });
    expect(entry).toBeUndefined();
    expect(seen).toEqual([{ package: PACKAGE, version: '1.7.3', cliVersion: '2.1.330', verified: true, source: 'bundled' }]);
  });

  it('uses the cached paired release for an older CLI without downloading', async () => {
    const cached = cachedAdapterEntry(CACHE, CELL, PACKAGE, '1.6.2', 'dist/index.js');
    const deps = fakeDeps({ cli: '2.1.300', files: [cached] });
    const { seen, report } = recorder();
    expect(await resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps, report })).toBe(cached);
    expect(deps.installs).toEqual([]);
    expect(seen.at(-1)?.source).toBe('cached');
  });

  it('downloads a missing paired release once for concurrent callers and reports downloading → cached', async () => {
    let release!: () => void;
    const deps = fakeDeps({ cli: '2.1.300', install: () => new Promise<void>((resolve) => { release = resolve; }) });
    const { seen, report } = recorder();
    const wait = { onWaiting: vi.fn(), onSettled: vi.fn() };
    const a = resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps, report, wait });
    const b = resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps, report });
    await vi.waitFor(() => expect(deps.installs).toEqual([`${PACKAGE}@1.6.2`]));
    release();
    const [ea, eb] = await Promise.all([a, b]);
    expect(ea).toBe(cachedAdapterEntry(CACHE, CELL, PACKAGE, '1.6.2', 'dist/index.js'));
    expect(eb).toBe(ea);
    expect(deps.installs).toHaveLength(1);
    expect(wait.onWaiting).toHaveBeenCalledWith(`${PACKAGE}@1.6.2`);
    expect(wait.onSettled).toHaveBeenCalledOnce();
    expect(seen.map((s) => s.source)).toEqual(['downloading', 'cached']);
  });

  it('fails loudly when the download fails: no other version, status failed with the reason', async () => {
    const deps = fakeDeps({ cli: '2.1.300', install: async () => { throw new Error('ENOTFOUND registry'); } });
    const { seen, report } = recorder();
    await expect(resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps, report }))
      .rejects.toThrow(/ENOTFOUND registry/);
    expect(seen.at(-1)).toMatchObject({ source: 'failed', version: '1.6.2', error: expect.stringContaining('ENOTFOUND') });
  });

  it('pairs a CLI newer than anything verified with the newest release, marks it unverified and refreshes the table', async () => {
    const deps = fakeDeps({ cli: '2.1.400' });
    const { seen, report } = recorder();
    expect(await resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps, report })).toBeUndefined();
    expect(seen.at(-1)).toMatchObject({ version: '1.7.3', verified: false, source: 'bundled' });
    await vi.waitFor(() => expect(deps.fetches).toBe(1));
  });

  it('falls back to the bundled adapter only when one is bundled; a download-only adapter says it cannot read the CLI', async () => {
    const { report } = recorder();
    expect(await resolvePairedAdapterEntry({ spec: bundledSpec(), cliPath: '/bin/claude', env: {}, cacheDir: CACHE, deps: fakeDeps({ cli: null }), report })).toBeUndefined();
    await expect(resolvePairedAdapterEntry({ spec: bundledSpec({ bundledAlias: undefined }), cliPath: '/bin/pi', env: {}, cacheDir: CACHE, deps: fakeDeps({ cli: null }), report }))
      .rejects.toThrow(/版本/);
  });

  it('a download-only adapter never uses the bundled version, even when the numbers match', async () => {
    const deps = fakeDeps({ cli: '2.1.330' });
    const { report } = recorder();
    const entry = await resolvePairedAdapterEntry({ spec: bundledSpec({ bundledAlias: undefined }), cliPath: '/bin/x', env: {}, cacheDir: CACHE, deps, report });
    expect(entry).toBe(cachedAdapterEntry(CACHE, CELL, PACKAGE, '1.7.3', 'dist/index.js'));
    expect(deps.installs).toEqual([`${PACKAGE}@1.7.3`]);
  });

  it('prefetch (agent management) downloads in the background and reports a failure instead of throwing', async () => {
    const ok = fakeDeps({ cli: null });
    const okSeen = recorder();
    ensurePairedAdapter({ spec: bundledSpec(), cliVersion: '2.1.300', env: {}, cacheDir: CACHE, deps: ok, report: okSeen.report });
    await vi.waitFor(() => expect(okSeen.seen.map((s) => s.source)).toEqual(['downloading', 'cached']));

    const bad = fakeDeps({ cli: null, install: async () => { throw new Error('offline'); } });
    const badSeen = recorder();
    ensurePairedAdapter({ spec: bundledSpec({ cell: CELL }), cliVersion: '2.1.301', env: {}, cacheDir: '/other-cache', deps: bad, report: badSeen.report });
    await vi.waitFor(() => expect(badSeen.seen.at(-1)).toMatchObject({ source: 'failed', error: expect.stringContaining('offline') }));
  });

  it('a table without the declared cell is a packaging error, reported as failed by prefetch', () => {
    const { seen, report } = recorder();
    ensurePairedAdapter({ spec: bundledSpec({ cell: 'pi-acp' }), cliVersion: '0.70.0', env: {}, cacheDir: CACHE, deps: fakeDeps({ cli: null }), report });
    expect(seen).toEqual([expect.objectContaining({ source: 'failed', error: expect.stringContaining('no pi-acp releases') })]);
  });
});
