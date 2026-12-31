import { egress } from '@gugu/core/shared/egress';
import { PLATFORMS, releaseSourceSchema } from '@gugu/session-core/deps';
import { HostDependencyManager, resolveInstallOptions } from '@gugu/session-core/deps/runtime';
import { NodeExecutionContext } from '@gugu/session-core/exec';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentUpdateService } from './agent-update-service';
import { resolveMiseDistribution } from './mise-distribution';
import { getDependencyDescriptor } from './registry';

afterEach(() => { vi.restoreAllMocks(); });

it.each(['latest', '^1.2.3', '1.2', '1.2.3-rc..1', '1.2.3-rc.01'])('rejects a non-exact npm pin %s', version => {
  expect(releaseSourceSchema.safeParse({ kind: 'npm', package: 'example', version }).success).toBe(false);
});

it('uses the DSH prerelease for installation, every registry row and a fresh update check', async () => {
  const pin = '0.4.0-rc.1';
  const descriptor = getDependencyDescriptor('dsh')!;
  const fetch = vi.spyOn(egress, 'fetch').mockImplementation(async url =>
    Response.json({ version: String(url).endsWith('/' + pin) ? pin : '0.4.0-rc.2' }));
  const service = new AgentUpdateService();
  for (const platform of PLATFORMS) {
    const options = resolveInstallOptions(descriptor, platform);
    const sources = await service.fetchInstallSourceVersions('dsh', options);
    expect(sources.official).toEqual({ version: pin, outdated: false });
    for (const option of options) {
      expect(sources[option.registry!]?.version).toBe(pin);
      expect(option.command).toBe('mise install npm:@deepseek-ai/dsh@' + pin);
      expect(option.updateCommand).toBe(option.command);
      const target = option.target;
      if (target?.kind !== 'mise') throw new Error('Expected a managed install');
      const distribution = await resolveMiseDistribution(target, option.registry);
      expect(distribution).toMatchObject({ kind: 'npm', installVersion: pin });
      expect(distribution.config).toContain('"npm:@deepseek-ai/dsh" = "' + pin + '"');
    }
  }

  const ctx = new NodeExecutionContext();
  vi.spyOn(ctx, 'exec').mockImplementation(async command => ({
    stdout: command === 'which' ? '/bin/dsh\n' : pin + '\n', stderr: '',
  }));
  const manager = new HostDependencyManager(ctx, {
    platform: 'linux', dependencies: [descriptor],
    installMethodDetector: { detect: async () => ({ kind: 'mise', confidence: 'confirmed', ours: true }), invalidate() {} },
  });
  await manager.probe('dsh', { waitForInstallations: true });
  await service.refreshLatestVersion('dsh');
  const host = service.enrichHostDependency('dsh', manager.getHostDependency('dsh')!);
  expect(host.installations[0]).toMatchObject({ version: pin, latestVersion: pin, updateAvailable: false });
  expect(service.updateTarget('dsh', host)).toBe(pin);
  expect(service.getUpdateInfo('dsh', '0.4.0-rc.0').updateAvailable).toBe(true);
  expect(service.getUpdateInfo('dsh', '0.4.0-rc.2').updateAvailable).toBe(false);
  expect(fetch.mock.calls.every(([url]) => String(url).endsWith('/%40deepseek-ai%2Fdsh/' + pin))).toBe(true);
});
