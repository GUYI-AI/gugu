import { describe, expect, it, vi } from 'vitest';

vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('../agents/agent-payload-builder', () => ({ toAgentInstallationStatus: vi.fn() }));
vi.mock('./registry', () => ({ getDependencyDescriptor: vi.fn() }));
vi.mock('../agents/plugin-registry', () => ({ getPlugin: vi.fn(), findPlugin: vi.fn() }));

import { AgentUpdateService } from './agent-update-service';
import { findPlugin } from '../agents/plugin-registry';
import { getDependencyDescriptor } from './registry';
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

describe('AgentUpdateService 备适配器:只把「没有这一家」当成没有适配器', () => {
  const event = { id: 'not-a-plugin', state: { id: 'not-a-plugin', status: 'available', version: '1.0.0' }, connectionId: 'local' };
  const handle = (service: AgentUpdateService) =>
    (service as unknown as { handleManagerEvent(e: unknown): void }).handleManagerEvent(event);

  it('没有这一家的插件 → 不备适配器,照常往下走', () => {
    vi.mocked(getDependencyDescriptor).mockReturnValue({ id: 'not-a-plugin', category: 'agent' } as never);
    vi.mocked(findPlugin).mockReturnValue(undefined);
    expect(() => handle(new AgentUpdateService())).not.toThrow();
  });

  it('插件表本身出错 → 照实抛出,❌ 被当成「没有适配器」吞掉', () => {
    vi.mocked(getDependencyDescriptor).mockReturnValue({ id: 'not-a-plugin', category: 'agent' } as never);
    vi.mocked(findPlugin).mockImplementation(() => { throw new Error('plugin registry broken'); });
    expect(() => handle(new AgentUpdateService())).toThrow(/plugin registry broken/);
  });
});
