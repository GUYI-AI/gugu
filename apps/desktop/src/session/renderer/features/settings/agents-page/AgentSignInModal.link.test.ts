import { JSDOM } from 'jsdom';
import { observable, reaction, runInAction } from 'mobx';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatusModelState } from '@gugu/session-core/workspace-server/agent-config';
import { LoginRefusedError } from '@renderer/lib/acp/login-refused-error';
import { authLoginOutcomeSchema, agentConfigAuthErrorSchema } from '@gugu/session-core/workspace-server/agent-config';
import { enUSCapabilityMessages, zhCNCapabilityMessages } from '@renderer/localization/messages-capabilities';
import { loginFailureText } from './login-success';

const mocks = vi.hoisted(() => ({
  binding: null as null | {
    status: { follow(listener: (state: AuthStatusModelState) => void): () => void };
    sendInput: ReturnType<typeof vi.fn>;
    markUrlHandled: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    refreshStatus: ReturnType<typeof vi.fn>;
    confirm: ReturnType<typeof vi.fn>;
  },
  opened: [] as string[],
  refuseBrowser: false,
  startFailure: null as Error | null,
  logged: [] as unknown[],
}));

const state = observable.box<AuthStatusModelState>({ status: { kind: 'unauthenticated' }, login: null }, { deep: false });

vi.mock('@renderer/lib/acp/auth-login-binding', () => ({
  AcpAuthLoginBinding: {
    create: async () => {
      if (mocks.startFailure) throw mocks.startFailure;
      mocks.binding = {
        status: { follow: (listener) => reaction(() => state.get(), listener, { fireImmediately: true }) },
        sendInput: vi.fn(),
        markUrlHandled: vi.fn(),
        dispose: vi.fn(),
        refreshStatus: vi.fn(),
        confirm: vi.fn(),
      };
      return mocks.binding;
    },
  },
}));
vi.mock('@renderer/lib/open-web-link', () => ({
  openExternalLinkInBrowser: (url: string, onError?: (error: Error) => void) => {
    mocks.opened.push(url);
    if (mocks.refuseBrowser) onError?.(new Error('Synthetic browser refusal'));
  },
  copyExternalLink: async () => true,
}));
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgent: () => ({ state: 'value', value: null, stale: false, error: null }) }));
vi.mock('@/components/settings/addServer/CommandBlock', () => ({ CommandBlock: () => null }));
vi.mock('@/i18n/registerSettingsCatalog', () => ({}));
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: (...args: unknown[]) => mocks.logged.push(args) }) }));
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }));
// 不带 autoFocus:React 在 jsdom 里给获得焦点的输入框挂旧式 change 垫片(attachEvent),会刷一串无关报错。
vi.mock('@renderer/lib/ui/input', () => ({
  Input: ({ autoFocus: _autoFocus, ...props }: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement('input', props),
}));
vi.mock('@renderer/lib/ui/dialog', () => {
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children);
  return { DialogHeader: pass, DialogTitle: pass, DialogContentArea: pass, DialogFooter: pass };
});
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({
    translate: (key: string, values?: Record<string, string>) =>
      values ? `${key}:${Object.values(values).join(',')}` : key,
  }),
}));

const { AgentSignInModal, LinkSignIn } = await import('./AgentSignInModal');

const LINK = 'https://claude.ai/oauth/authorize?code=true';

function login(patch: Partial<NonNullable<AuthStatusModelState['login']>> = {}): AuthStatusModelState['login'] {
  return {
    methodId: 'login',
    startedAt: 1,
    transport: 'terminal',
    pendingUrl: { id: 'u1', url: LINK },
    userCode: null,
    awaitingInput: false,
    inputPromptCount: 0,
    exit: null,
    ...patch,
  };
}

describe('终端登录不摆终端:链接 + 等待 + 填码(#2507)', () => {
  let dom: JSDOM;
  let root: Root;
  const q = (id: string) => dom.window.document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const set = async (next: AuthStatusModelState) => {
    await act(async () => runInAction(() => state.set(next)));
  };
  const render = async (onSuccess = vi.fn(), connectionId?: string, transport: 'terminal' | 'acp-authenticate' = 'terminal') => {
    await act(async () => {
      root.render(
        React.createElement(AgentSignInModal, {
          providerId: connectionId ? 'codex' : 'claude',
          connectionId,
          providerName: 'Claude Code',
          step: { methodId: 'login', transport },
          onSuccess,
          onClose: vi.fn(),
        })
      );
    });
    return onSuccess;
  };

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    root = createRoot(dom.window.document.getElementById('root')!);
    mocks.binding = null;
    mocks.opened = [];
    mocks.refuseBrowser = false;
    mocks.startFailure = null;
    mocks.logged = [];
    runInAction(() => state.set({ status: { kind: 'unauthenticated' }, login: null }));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('没有终端;链接到了 ⇒「打开授权页」可点,打开的就是那条链接', async () => {
    await render();
    expect(dom.window.document.querySelector('.xterm')).toBeNull();
    expect(q('agent-sign-in-starting')).not.toBeNull();
    expect((q('agent-sign-in-open-page') as HTMLButtonElement).disabled).toBe(true);
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    expect(q('agent-sign-in-waiting')).not.toBeNull();
    expect(mocks.binding?.markUrlHandled).toHaveBeenCalledWith('u1');
    await act(async () => q('agent-sign-in-open-page')!.click());
    expect(mocks.opened).toEqual([LINK]);
  });

  it('keeps the link and announces a refused browser launch in the same dialog', async () => {
    await render();
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    mocks.refuseBrowser = true;
    await act(async () => q('agent-sign-in-open-page')!.click());
    expect(dom.window.document.querySelector('[role="alert"]')?.textContent).toBe('agentsPage.signInBrowserUnavailable');
    expect(q('agent-sign-in-copy-link')).not.toBeNull();
    expect(mocks.binding?.dispose).not.toHaveBeenCalled();
    expect(mocks.opened).toEqual([LINK]);
  });

  it('shows the host outcome of a failed Codex browser sign-in', async () => {
    await render(vi.fn(), 'native');
    await set({ status: { kind: 'unauthenticated' }, login: login({
      transport: 'acp-authenticate', outcome: { kind: 'failed', message: 'Synthetic host rejected the login' },
    }) });
    expect(q('agent-sign-in-failed')).not.toBeNull();
    expect(dom.window.document.querySelector('[role="alert"]')?.textContent).toBe('Synthetic host rejected the login');
  });

  it('设备码单独摆出来', async () => {
    await render();
    await set({ status: { kind: 'unauthenticated' }, login: login({ userCode: 'WDJB-MJHT' }) });
    expect(q('agent-sign-in-user-code')?.textContent).toBe('WDJB-MJHT');
  });

  it('CLI 要码 ⇒ 出输入框;交上去的码带回车送进登录,随后显示正在验证;码没过 ⇒ 说清楚再要', async () => {
    await render();
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    expect(q('agent-sign-in-code-input')).toBeNull();
    await set({ status: { kind: 'unauthenticated' }, login: login({ awaitingInput: true, inputPromptCount: 1 }) });
    const input = q('agent-sign-in-code-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    input.value = '  abc123#state  ';
    await act(async () => {
      q('agent-sign-in-code-form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.binding?.sendInput).toHaveBeenCalledWith('abc123#state\r');
    await set({ status: { kind: 'unauthenticated' }, login: login({ awaitingInput: false, inputPromptCount: 1 }) });
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInVerifying');
    await set({ status: { kind: 'unauthenticated' }, login: login({ awaitingInput: true, inputPromptCount: 2 }) });
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInCodeRejected');
    expect(q('agent-sign-in-code-input')).not.toBeNull();
  });

  it('要的是 API Key ⇒ 说「创建一把粘贴到下面」,不摆「正在等待授权」', async () => {
    await render();
    await set({
      status: { kind: 'unauthenticated' },
      login: login({ awaitingInput: true, inputPromptCount: 1, inputKind: 'key' }),
    });
    expect((q('agent-sign-in-code-input') as HTMLInputElement).type).toBe('password');
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInWaitingKey');
    expect(q('agent-sign-in-waiting')).toBeNull();
  });

  it('登录命令失败退出 ⇒ 摆出它最后几行原话,给「重试」', async () => {
    await render();
    await set({
      status: { kind: 'unauthenticated' },
      login: login({ exit: { exitCode: 1, signal: null, tail: 'Error: token exchange failed (403)' } }),
    });
    expect(q('agent-sign-in-failed')?.textContent).toContain('Error: token exchange failed (403)');
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInRetry');
  });

  it('钥匙串锁着、Claude Code 存不下登录 ⇒ 不摆像是码错了的原话,说清楚去解锁再重试', async () => {
    await render();
    const tail = "Paste code here if prompted > Login failed: Couldn't save your login. If your Mac's keychain is locked, unlock it and log in again.";
    await set({ status: { kind: 'unauthenticated' }, login: login({ exit: { exitCode: 1, signal: null, tail } }) });
    expect(q('agent-sign-in-keychain-locked')?.textContent).toBe('agentsPage.signInKeychainLocked');
    expect(q('agent-sign-in-failed')?.textContent).not.toContain("Couldn't save your login");
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInRetry');
  });

  it('「粘贴」把剪贴板里的码填进框里,交不交由人点', async () => {
    vi.stubGlobal('navigator', { clipboard: { readText: async () => ' abc123#state\n' } });
    await render();
    await set({ status: { kind: 'unauthenticated' }, login: login({ awaitingInput: true, inputPromptCount: 1 }) });
    await act(async () => q('agent-sign-in-code-paste')!.click());
    expect((q('agent-sign-in-code-input') as HTMLInputElement).value).toBe('abc123#state');
    expect(mocks.binding?.sendInput).not.toHaveBeenCalled();
  });

  it('登录起不来 ⇒ 原文进日志,界面只说没登录成功并给「重试」', async () => {
    mocks.startFailure = new Error('host rpc: ECONNRESET at 127.0.0.1:41507');
    await render();
    expect(q('agent-sign-in-failed')).not.toBeNull();
    expect(dom.window.document.body.textContent).not.toContain('ECONNRESET');
    expect(dom.window.document.body.textContent).toContain('agentsPage.signInRetry');
    expect(mocks.logged).toHaveLength(1);
  });

  it('宿主拒绝起这趟登录 ⇒ 把它说的原因摆出来,不只说「登录未完成」', async () => {
    mocks.startFailure = new LoginRefusedError('现有 CLI 配置不支持在这里重新登录。请添加独立账号连接，原登录会保留。');
    await render();
    expect(q('agent-sign-in-failed')?.textContent).toContain('现有 CLI 配置不支持在这里重新登录');
  });

  it('localizes the structured refusal and does not display its raw diagnostic', async () => {
    mocks.startFailure = new LoginRefusedError('raw diagnostic /home/private', 'native-login-refused');
    await render();
    expect(q('agent-sign-in-failed')?.textContent).toContain('agentsPage.loginFailureNative');
    expect(q('agent-sign-in-failed')?.textContent).not.toContain('/home/private');
  });

  it.each([['not-installed', false], ['native-login-refused', true]] as const)('in the add-model dialog, %s offers a new link by retrying: %s', async (reason, offered) => {
    mocks.startFailure = new LoginRefusedError('raw diagnostic', reason);
    const inline = { mode: 'code' as const, queue: { current: Promise.resolve() }, prepare: async () => ({ connectionId: 'new', confirm: async () => {}, cancel: async () => {} }), onBack: vi.fn(), onCancel: vi.fn(), onRetry: vi.fn() };
    await act(async () => root.render(React.createElement(LinkSignIn, { providerId: 'claude', providerName: 'Claude Code', methodId: 'login', onSuccess: vi.fn(), onClose: vi.fn(), inline } as unknown as React.ComponentProps<typeof LinkSignIn>)));
    const shown = q('subscription-authorization')?.textContent;
    expect(shown).toContain(reason === 'not-installed' ? 'agentsPage.loginFailureNotInstalled' : 'agentsPage.loginFailureNative');
    expect(shown?.includes('customModels.authorization.incomplete')).toBe(offered);
  });

  it('localizes the structured timeout received from the login replica', async () => {
    await render();
    await set({ status: { kind: 'unauthenticated' }, login: login({
      outcome: { kind: 'failed', reason: 'browser-timeout', message: 'raw diagnostic /home/private' },
    }) });
    expect(q('agent-sign-in-failed')?.textContent).toContain('agentsPage.loginFailureTimeout');
    expect(q('agent-sign-in-failed')?.textContent).not.toContain('/home/private');
  });

  it('uses the same presentation in the dedicated protocol dialog', async () => {
    await render(vi.fn(), undefined, 'acp-authenticate');
    await set({ status: { kind: 'unauthenticated' }, login: login({
      transport: 'acp-authenticate', outcome: { kind: 'failed', reason: 'spawn-failed', message: 'raw diagnostic /home/private' },
    }) });
    expect(q('agent-sign-in-failed')?.textContent).toContain('agentsPage.loginFailureSpawn');
    expect(q('agent-sign-in-failed')?.textContent).not.toContain('/home/private');
  });

  it('does not show Codex login success before the host confirms the draft', async () => {
    const confirmation = Promise.withResolvers<void>();
    const onSuccess = await render(vi.fn(), 'login-draft');
    mocks.binding?.confirm.mockReturnValueOnce(confirmation.promise);
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    await set({ status: { kind: 'authenticated' }, login: null });
    expect(mocks.binding?.confirm).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    await act(async () => confirmation.resolve());
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('reports a host refusal if the connection became busy after starting OAuth', async () => {
    const onSuccess = await render(vi.fn(), 'login-draft');
    mocks.binding?.confirm.mockRejectedValueOnce(new LoginRefusedError('Wait for this connection’s sessions to finish.'));
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    await set({ status: { kind: 'authenticated' }, login: null });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(q('agent-sign-in-failed')?.textContent).toContain('Wait for this connection');
    expect(mocks.binding?.dispose).toHaveBeenCalledWith(true);
    expect(dom.window.document.body.textContent).not.toContain('agentsPage.signInRetry');
  });

  it('读数翻成已登录 ⇒ 收掉登录进程并算成功', async () => {
    const onSuccess = await render();
    await set({ status: { kind: 'unauthenticated' }, login: login() });
    await set({ status: { kind: 'authenticated' }, login: null });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.binding?.dispose).toHaveBeenCalledWith(true);
  });
});

const fill = (text: string, values: object = {}) => Object.entries(values).reduce((filled, [name, value]) => filled.replace(`{${name}}`, String(value)), text);

it.each([
  ['spawn-failed', 'Could not start the sign-in process.', '无法启动登录进程。'],
  ['exited-before-completion', 'The sign-in process closed before finishing.', '登录进程在完成前退出。'],
  ['browser-timeout', 'Browser authorization did not finish in time.', '未能在规定时间内完成浏览器授权。'],
  ['native-login-refused', 'Add a separate account connection to sign in. Your existing CLI sign-in will stay unchanged.', '请添加独立账号连接来登录，原有的 CLI 登录不会改变。'],
  ['not-installed', 'Test Agent is not installed. Install it, then sign in.', '尚未安装 Test Agent，装好后再登录。'],
  ['already-signed-in', 'This connection is already signed in. Add a separate account connection to use another account.', '这个连接已经登录。如需使用其他账号，请添加独立账号连接。'],
] as const)('keeps %s through the wire parser and renders both real language catalogs', (reason, english, chinese) => {
  const message = 'private raw diagnostic';
  const refusal = agentConfigAuthErrorSchema.safeParse({ type: 'invalid-state', loginReason: reason, message });
  const failure = refusal.success && refusal.data.type === 'invalid-state'
    ? { message: refusal.data.message, reason: refusal.data.loginReason }
    : authLoginOutcomeSchema.parse({ kind: 'failed', reason, message });
  if (!('message' in failure)) throw new Error('Expected sign-in failure');
  expect(loginFailureText(failure, (key, values) => fill((enUSCapabilityMessages as Record<string, string>)[key], values), 'Test Agent')).toBe(english);
  expect(loginFailureText(failure, (key, values) => fill((zhCNCapabilityMessages as Record<string, string>)[key], values), 'Test Agent')).toBe(chinese);
});
