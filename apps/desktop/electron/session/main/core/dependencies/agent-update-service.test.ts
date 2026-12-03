import { egress } from '@gugu/core/shared/egress';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('../agents/agent-payload-builder', () => ({ toAgentInstallationStatus: vi.fn() }));
vi.mock('./registry', () => ({ getDependencyDescriptor: vi.fn() }));
vi.mock('../agents/plugin-registry', () => ({ getPlugin: vi.fn() }));

import { AgentUpdateService } from './agent-update-service';
import { LatestVersionService } from './latest-version-service';

const platform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';

function descriptor(methods: string[]) {
  return {
    id: 'pi',
    name: 'Pi',
    category: 'agent',
    commands: ['pi'],
    installCommands: { [platform]: methods.map((method) => ({ method, command: `${method} install pi` })) },
    updates: { kind: 'supported', update: { kind: 'package-manager' }, releaseSource: { kind: 'npm', package: 'pi' } },
  };
}

/** 用户自己用 Homebrew 装的那份:不归咕咕管(manageable=false)。 */
function ownCopy(version: string) {
  return {
    id: 'brew',
    version,
    manageable: false,
    provenance: { kind: 'brew', ours: false },
  };
}

function enrich(desc: unknown, version: string, latest: string) {
  const svc = new AgentUpdateService() as unknown as {
    applyEnrichment: (d: unknown, h: unknown, l: string) => { installations: Array<{ updateAvailable: boolean; latestVersion: string | null }> };
  };
  return svc.applyEnrichment(desc, { installations: [ownCopy(version)] }, latest).installations[0];
}

describe('AgentUpdateService 的「有新版本」判据', () => {
  it('settings metadata query only displays facts, with no install ranking or archive fetch', async () => {
    const version = vi.spyOn(LatestVersionService.prototype, 'fetchLatestVersion').mockResolvedValue('1.2.3');
    const platformBuild = vi.spyOn(LatestVersionService.prototype, 'probePlatformBuild').mockResolvedValue('ok');
    try {
      const service = new AgentUpdateService();
      expect(await service.fetchInstallSourceVersions('codex', [{ method: 'mise', command: 'install', registry: 'official', registryPackage: '@openai/codex' }])).toEqual({ official: { version: '1.2.3', outdated: false } });
      expect('installSourceOrder' in service).toBe(false);
      expect('installSourceRanking' in service).toBe(false);
      expect(version).toHaveBeenCalledOnce();
    } finally { version.mockRestore(); platformBuild.mockRestore(); }
  });
  it('a pinned source shows and probes its pin, not latest (OpenCode 2.x pinned at 2.4.3)', async () => {
    const version = vi.spyOn(LatestVersionService.prototype, 'fetchLatestVersion').mockResolvedValue('2.4.3');
    const platformBuild = vi.spyOn(LatestVersionService.prototype, 'probePlatformBuild').mockResolvedValue('ok');
    try {
      const service = new AgentUpdateService();
      await service.fetchInstallSourceVersions('opencode', [{ method: 'mise', command: 'install', registry: 'official', registryPackage: '@opencode/cli', registryVersion: '2.4.3' }], { platform: 'linux', arch: 'x64' } as never);
      expect(version).toHaveBeenCalledWith({ kind: 'npm', package: '@opencode/cli', version: '2.4.3' }, 'official');
      expect(platformBuild).toHaveBeenCalledWith('@opencode/cli', 'official', expect.anything(), '2.4.3');
    } finally { version.mockRestore(); platformBuild.mockRestore(); }
  });
  it('reads a pinned npm version and its platform build from the same pinned manifest', async () => {
    const fetch = vi.spyOn(egress, 'fetch').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/2.4.3-linux-x64')) return new Response(null, { status: 404 });
      if (path.endsWith('/2.4.3')) return Response.json({
        version: '2.4.3',
        optionalDependencies: { '@opencode/cli-linux-x64': 'npm:@opencode/cli@2.4.3-linux-x64' },
      });
      return Response.json({ version: '9.9.9' });
    });
    try {
      const service = new LatestVersionService();
      const source = { kind: 'npm', package: '@opencode/cli' } as const;
      const values = await Promise.all([
        service.fetchLatestVersion({ ...source, version: '2.4.3' }, 'official'),
        service.probePlatformBuild(source.package, 'official', { platform: 'linux', arch: 'x64' }, '2.4.3'),
        service.fetchLatestVersion(source, 'official'),
      ]);
      expect(values).toEqual(['2.4.3', 'missing', '9.9.9']);
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        'https://registry.npmjs.org/%40opencode%2Fcli/2.4.3',
        'https://registry.npmjs.org/%40opencode%2Fcli/latest',
        'https://registry.npmjs.org/%40opencode%2Fcli/2.4.3-linux-x64',
      ]);
    } finally { fetch.mockRestore(); }
  });
  it('自己装的那份落后了、咕咕装得了这一家 → 照实报新版本(点「更新」= 咕咕装一份最新的切过去)', () => {
    const inst = enrich(descriptor(['mise']), '0.84.2', '0.87.0');
    expect(inst.updateAvailable).toBe(true);
    expect(inst.latestVersion).toBe('0.87.0');
  });

  it('已经是最新版 → 不报', () => {
    expect(enrich(descriptor(['mise']), '0.87.0', '0.87.0').updateAvailable).toBe(false);
  });

  it('咕咕装不了这一家(没有托管安装)→ 不报:点了没有下一步', () => {
    expect(enrich(descriptor(['brew']), '0.84.2', '0.87.0').updateAvailable).toBe(false);
  });

});

describe('npm release metadata', () => {
  it('shares a pending manifest across version, refresh and platform reads for the same registry', async () => {
    const fetch = vi.spyOn(egress, 'fetch').mockImplementation(async (url) =>
      Response.json({ version: String(url).includes('npmmirror') ? '1.0.0' : '2.0.0' }));
    try {
      const service = new LatestVersionService();
      const source = { kind: 'npm', package: 'pi' } as const;
      const version = service.fetchLatestVersion(source);
      service.invalidate(source);
      const values = await Promise.all([
        version, service.fetchLatestVersion(source, 'official'),
        service.probePlatformBuild('pi', 'official', { platform: 'darwin', arch: 'arm64' }),
        service.fetchLatestVersion(source, 'npmmirror'),
      ]);
      expect(values).toEqual(['2.0.0', '2.0.0', 'ok', '1.0.0']);
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        'https://registry.npmjs.org/pi/latest', 'https://registry.npmmirror.com/pi/latest',
      ]);
      service.invalidate(source);
      await service.fetchLatestVersion(source);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      fetch.mockRestore();
    }
  });
});
