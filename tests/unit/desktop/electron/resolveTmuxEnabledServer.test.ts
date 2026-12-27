import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveTmuxEnabled } from '@main/core/projects/settings/resolve-tmux-enabled';

vi.mock('@main/core/settings/settings-service', () => ({
  appSettingsService: { get: async () => ({ tmuxByDefault: false }) },
}));

const platform = process.platform;
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });
const settings = { get: async () => ({}) } as unknown as Parameters<typeof resolveTmuxEnabled>[0];
const server = { GUGU_SERVER_MODE: '1', GUGU_TMUX_BIN: '/bundle/tmux' };

describe('tmux in server processes', () => {
  afterEach(() => setPlatform(platform));

  it('is forced for a gugu-server and for a Mac account process', async () => {
    setPlatform('linux');
    await expect(resolveTmuxEnabled(settings, undefined, { ...server, GUGU_DEVICE_KIND: 'server' })).resolves.toBe(true);
    setPlatform('darwin');
    await expect(resolveTmuxEnabled(settings, undefined, { ...server, GUGU_DEVICE_KIND: 'desktop' })).resolves.toBe(true);
  });
});
