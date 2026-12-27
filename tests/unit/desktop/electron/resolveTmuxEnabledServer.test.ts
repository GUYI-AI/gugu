import { afterEach, describe, expect, it } from 'vitest';
import { resolveTmuxEnabled } from '@main/core/projects/settings/resolve-tmux-enabled';

const platform = process.platform;
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });
const server = { GUGU_SERVER_MODE: '1', GUGU_TMUX_BIN: '/bundle/tmux' };

describe('which processes run sessions in tmux', () => {
  afterEach(() => setPlatform(platform));

  it('a gugu-server and an account process on Mac or Linux that ships tmux', () => {
    setPlatform('linux');
    expect(resolveTmuxEnabled({ ...server, GUGU_DEVICE_KIND: 'server' })).toBe(true);
    setPlatform('darwin');
    expect(resolveTmuxEnabled({ ...server, GUGU_DEVICE_KIND: 'desktop' })).toBe(true);
  });

  it('never Windows, a process that is not a server, or a server without its tmux', () => {
    setPlatform('win32');
    expect(resolveTmuxEnabled(server)).toBe(false);
    setPlatform('linux');
    expect(resolveTmuxEnabled({ GUGU_TMUX_BIN: '/bundle/tmux' })).toBe(false);
    expect(resolveTmuxEnabled({ GUGU_SERVER_MODE: '1' })).toBe(false);
  });
});
