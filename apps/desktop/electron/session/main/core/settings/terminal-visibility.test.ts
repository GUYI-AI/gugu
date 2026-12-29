import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSessionHostCopy, type SessionHostCopy } from '../host-copy';

const terminal = vi.hoisted(() => ({ enabled: false as boolean | null }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('./settings-service', () => ({ appSettingsService: { get: async () => terminal } }));

const { assertTerminalModeAllowed, migratedTerminalEnabled } = await import('./terminal-visibility');
setSessionHostCopy({ terminalModeOff: 'terminal is off on {computer}' } as unknown as SessionHostCopy);

describe('migratedTerminalEnabled', () => {
  it('turns the terminal on for someone who last picked the coding view by hand', () => {
    expect(migratedTerminalEnabled({ lastPickedView: 'code', hasOpenedShellTerminal: false })).toBe(true);
  });

  it('turns the terminal on for someone who has opened a shell terminal tab', () => {
    expect(migratedTerminalEnabled({ lastPickedView: 'general', hasOpenedShellTerminal: true })).toBe(true);
  });

  it('keeps the terminal off for everyone else, new installs included', () => {
    expect(migratedTerminalEnabled({ lastPickedView: 'general', hasOpenedShellTerminal: false })).toBe(false);
  });
});

describe('assertTerminalModeAllowed', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses a new terminal session while the switch is off or not decided yet', async () => {
    for (const enabled of [false, null]) {
      terminal.enabled = enabled;
      await expect(assertTerminalModeAllowed('pty')).rejects.toThrow('terminal is off on ');
      await expect(assertTerminalModeAllowed('acp')).resolves.toBeUndefined();
    }
  });

  it('allows it with the switch on', async () => {
    terminal.enabled = true;
    await expect(assertTerminalModeAllowed('pty')).resolves.toBeUndefined();
  });

  it('asks the desktop\'s account process, and not a server nobody has the screen of', async () => {
    terminal.enabled = false;
    vi.stubEnv('GUGU_SERVER_MODE', '1');
    vi.stubEnv('GUGU_DEVICE_KIND', 'desktop');
    await expect(assertTerminalModeAllowed('pty')).rejects.toThrow('terminal is off on ');
    vi.stubEnv('GUGU_DEVICE_KIND', 'server');
    await expect(assertTerminalModeAllowed('pty')).resolves.toBeUndefined();
  });
});
