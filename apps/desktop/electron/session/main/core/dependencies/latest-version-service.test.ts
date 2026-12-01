import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ warn: vi.fn(), fetch: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: h.warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));
vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch: h.fetch } }));

const { LatestVersionService } = await import('./latest-version-service');

describe('LatestVersionService: a failed read is seen (gugu-dev#1908)', () => {
  beforeEach(() => { h.warn.mockReset(); h.fetch.mockReset(); });

  it('logs which source and registry failed and why, once, and answers null without retrying', async () => {
    h.fetch.mockRejectedValue(new Error('connect ETIMEDOUT 104.16.0.35:443'));
    const service = new LatestVersionService();
    await expect(service.fetchLatestVersion({ kind: 'npm', package: '@openai/codex' } as never, 'official')).resolves.toBeNull();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith('[latest-version] could not read the latest version', expect.objectContaining({
      source: 'npm', registry: 'official', error: expect.stringContaining('ETIMEDOUT'),
    }));
  });
});
