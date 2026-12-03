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
  it('the latest version of a pinned npm source is its pin: the registry is asked for that exact version', async () => {
    const fetcher = vi.fn(async (url: string) => Response.json({ version: url.endsWith('/2.4.3') ? '2.4.3' : '9.9.9' }));
    vi.stubGlobal('fetch', fetcher);
    try {
      const latest = await new LatestVersionService().fetchLatestVersion({ kind: 'npm', package: '@opencode/cli', version: '2.4.3' }, 'official');
      expect(latest).toBe('2.4.3');
      expect(String(fetcher.mock.calls[0]![0])).toMatch(/%40opencode%2Fcli\/2\.4\.3$/);
    } finally { vi.unstubAllGlobals(); }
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
