import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/lib/ipc', () => ({ rpc: {} }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn(), dismissNotice: vi.fn() }));
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values?: Record<string, unknown>) => `${key}${values ? JSON.stringify(values) : ''}`,
}));
vi.mock('../remote-hosts-store', () => ({ remoteHostsStore: { device: () => null } }));

const { openExternalFromMachine, LOGIN_FORWARD_MS } = await import('./remote-open-external');

function setup(hasBrowserTab = false, browser = true) {
  const link = { browser };
  const target = {
    deviceId: 'd1',
    sessionId: 'c1',
    hasBrowser: () => link.browser,
    showInBrowserTab: vi.fn(async (_url: string) => true),
    hasBrowserTab: () => hasBrowserTab,
    openInBrowserTab: vi.fn(),
  };
  const deps = {
    openSystemBrowser: vi.fn(),
    forward: vi.fn(async (): Promise<'ok' | 'busy' | 'failed'> => 'ok'),
    release: vi.fn(),
    tell: vi.fn(),
    ask: vi.fn<(input: { key: string; title: () => string; open: () => void }) => void>(),
    deviceLabel: () => 'box',
  };
  /** The person presses the button of the latest notice. */
  const press = () => deps.ask.mock.lastCall![0].open();
  return { target, deps, press, link };
}

describe('a program on that machine opens a web page (VS Code remote $BROWSER)', () => {
  it('opens nothing and forwards nothing until the person presses the button', () => {
    const { target, deps, press } = setup();
    const url = 'https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fcb';
    expect(openExternalFromMachine(target, { url, requestId: 'r1' }, deps)).toEqual({ ok: true });
    expect(deps.ask).toHaveBeenCalledOnce();
    expect(deps.ask.mock.lastCall![0].key).toBe('remote-open:r1');
    expect(deps.ask.mock.lastCall![0].title()).toContain('claude.ai');
    expect(deps.openSystemBrowser).not.toHaveBeenCalled();
    expect(target.openInBrowserTab).not.toHaveBeenCalled();
    expect(deps.forward).not.toHaveBeenCalled();
    press();
    expect(deps.openSystemBrowser).toHaveBeenCalledExactlyOnceWith(url);
    expect(deps.forward).toHaveBeenCalledOnce();
  });

  it("opens the machine's own localhost in the session browser tab (it forwards the port)", () => {
    const { target, deps, press } = setup();
    expect(openExternalFromMachine(target, { url: 'http://localhost:5173/', requestId: 'r' }, deps)).toEqual({ ok: true });
    press();
    expect(target.showInBrowserTab).toHaveBeenCalledWith('http://localhost:5173/');
    expect(deps.openSystemBrowser).not.toHaveBeenCalled();
  });

  it('says plainly that a cloud-only machine has no localhost pages here', () => {
    const { target, deps } = setup(false, false);
    expect(openExternalFromMachine(target, { url: 'http://localhost:5173/', requestId: 'r' }, deps)).toEqual({
      ok: false,
      failure: 'no_browser',
    });
    expect(deps.tell).toHaveBeenCalledWith(expect.stringContaining('remotePorts.tunnelLoopback'));
  });

  it('opens other pages in the system browser, or in the session browser tab when one is open', () => {
    const none = setup(false);
    openExternalFromMachine(none.target, { url: 'https://github.com/login/device', requestId: 'r' }, none.deps);
    none.press();
    expect(none.deps.openSystemBrowser).toHaveBeenCalledWith('https://github.com/login/device');
    const withTab = setup(true);
    openExternalFromMachine(withTab.target, { url: 'https://github.com/login/device', requestId: 'r' }, withTab.deps);
    withTab.press();
    expect(withTab.target.openInBrowserTab).toHaveBeenCalledWith('https://github.com/login/device');
    expect(withTab.deps.openSystemBrowser).not.toHaveBeenCalled();
  });

  it('forwards the sign-in callback port (same number) and lets go of it after a while', () => {
    const { target, deps, press } = setup();
    const url = 'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback';
    openExternalFromMachine(target, { url, requestId: 'req-9' }, deps);
    press();
    expect(deps.forward).toHaveBeenCalledWith({ deviceId: 'd1', sessionId: 'c1', remotePort: 1455, holder: 'login:req-9' });
    expect(deps.release).toHaveBeenCalledWith({ deviceId: 'd1', remotePort: 1455, holder: 'login:req-9' }, LOGIN_FORWARD_MS);
    expect(deps.openSystemBrowser).toHaveBeenCalledWith(url);
  });

  it('still opens the sign-in page on a cloud-only machine, and says the callback cannot come back', () => {
    const { target, deps, press } = setup(false, false);
    const url = 'https://x.test/?redirect_uri=http://localhost:1455/cb';
    openExternalFromMachine(target, { url, requestId: 'r' }, deps);
    press();
    expect(deps.forward).not.toHaveBeenCalled();
    expect(deps.tell).toHaveBeenCalledWith(expect.stringContaining('remotePorts.tunnelLoginCallback'));
    expect(deps.openSystemBrowser).toHaveBeenCalledWith(url);
  });

  it('never moves a sign-in callback to another local port: busy here = say so', async () => {
    const { target, deps, press } = setup();
    deps.forward.mockImplementation(async () => 'busy' as const);
    openExternalFromMachine(target, { url: 'https://x.test/?redirect_uri=http://localhost:1455/cb', requestId: 'r' }, deps);
    press();
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.tell).toHaveBeenCalledWith(expect.stringContaining('remotePorts.localPortBusy'));
  });

  it('says so when the session cannot be shown any more', async () => {
    const { target, deps, press } = setup();
    target.showInBrowserTab.mockResolvedValue(false);
    openExternalFromMachine(target, { url: 'http://localhost:5173/', requestId: 'r' }, deps);
    expect(deps.tell).not.toHaveBeenCalled();
    press();
    await Promise.resolve();
    expect(deps.tell).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('remotePorts.openFailed'));
  });

  it('reads the link at the click: a machine that dropped to cloud only says it has no localhost pages', () => {
    const { target, deps, press, link } = setup();
    openExternalFromMachine(target, { url: 'http://localhost:5173/', requestId: 'r' }, deps);
    link.browser = false;
    press();
    expect(target.showInBrowserTab).not.toHaveBeenCalled();
    expect(deps.tell).toHaveBeenCalledWith(expect.stringContaining('remotePorts.tunnelLoopback'));
  });
});
