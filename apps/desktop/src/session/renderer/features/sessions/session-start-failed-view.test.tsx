// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageProvider } from '@gugu/session-ui/react/components';
import { translateSessionMessage } from '@renderer/localization/locale-store';

// #7092 免费号首启一条会员模型的任务,签票被拒。owner:「模型不能用，不能说任务不能启动吧」「只是个模型不能用」。
const stop = vi.fn();
vi.mock('./stores/session-life-views', () => ({ stopSessionLife: (id: string) => stop(id) }));
const invoke = vi.fn();
const openMembershipPage = vi.fn();
vi.mock('@renderer/lib/ipc', () => ({
  invokeOnMachine: (...args: unknown[]) => invoke(...args),
  rpcOn: () => ({ agents: { modelCatalog: async () => ({ state: { kind: 'unknown' }, refreshing: false, gugu: { offered: true } }) } }),
}));
const machine = vi.hoisted(() => ({ id: null as string | null, connection: 'connected' }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => machine.id } }));
vi.mock('@renderer/lib/machine-clients', () => ({ machineLabel: () => 'Study PC' }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { connectionState: () => machine.connection } }));
const openShellSettings = vi.fn();
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: (...args: unknown[]) => openShellSettings(...args) }));
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({ remote: null }) }));
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgents: () => ({ state: 'value', value: [], stale: false, error: null }) }));
vi.mock('@renderer/features/settings/agents-page/AgentDetailModal', () => ({ AgentDetailModal: () => null }));
vi.mock('@renderer/features/sessions/session-config/use-composer-model-options', () => ({
  openMembershipPage: () => openMembershipPage(),
}));
// The catalog is read again after it was seeded: the backend answers what was seeded.
const catalogAnswer = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('@/lib/agentModelSelection', async (original) => ({
  ...await original<object>(), fetchPlatformModelCatalog: async () => catalogAnswer.rows,
}));

import { SessionStartFailedView } from './session-start-failed-view';
import type { SessionStartupFailure } from './stores/session-startup-failures';
import { notifyManager } from '@tanstack/react-query';
import { queryClient } from '@/lib/replica';
import { accountCatalogRows, seedPlatformCatalog } from '@renderer/tests/platform-catalog-fixture';
// Deliver query results in the same task they resolve in, so a test's flush sees them.
notifyManager.setScheduler((callback) => callback());

// The account's catalog (what the composer's Gugu group derives from) and the session's own decision (the host's).
const ROWS = [
  { id: 'glm-5.3-flash', displayName: 'GLM-5.3 Flash', protocol: 'openai-responses' as const },
  { id: 'glm-5.3', displayName: 'GLM-5.3', protocol: 'openai-responses' as const, requiresMembership: true },
];
const CATALOG = { models: [], sessionSelection: { modelId: 'glm-5.3' } };
catalogAnswer.rows = accountCatalogRows(ROWS);

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MessageProvider locale="zh-CN" translate={translateSessionMessage}>
        {node}
      </MessageProvider>
    );
    await Promise.resolve();
    await Promise.resolve();
    // The shared catalog query notifies on the next macrotask.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(testId: string): HTMLButtonElement {
  const found = container!.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`no ${testId}`);
  return found;
}

beforeEach(() => {
  queryClient.clear();
  seedPlatformCatalog({ rows: ROWS, providers: ['codex'] });
  invoke.mockReset().mockResolvedValue(CATALOG);
  openMembershipPage.mockReset();
  openShellSettings.mockReset();
  machine.id = null;
  machine.connection = 'connected';
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('SessionStartFailedView — the model needs a membership', () => {
  const failure: SessionStartupFailure = {
    sessionId: 'session-1',
    message: "Error invoking remote method 'pty:start': Error: gugu-models:membership-required",
    retrying: false,
    runtimeUpgrade: null,
  };

  // 按钮照规格原因表:要会员给「开通会员」,另带「我开好了」(开完回来再起一次);❌ 再摆「换模型」。
  it('talks about the model, not about a broken task, and offers getting a membership', async () => {
    const onRetry = vi.fn();
    const onSwitchModel = vi.fn();
    await render(
      <SessionStartFailedView failure={failure} onRetry={onRetry} providerId="codex" onSwitchModel={onSwitchModel} />
    );

    const text = container!.textContent ?? '';
    // 要会员的是咕咕提供的那一个:名字照模型按钮的叫法带「咕咕」,❌ 裸名(用户自己的同名模型不用会员)。
    expect(text).toContain('Gugu GLM-5.3 requires a membership');
    expect(text).not.toContain('无法启动');
    expect(text).not.toMatch(/could not start/i);
    expect(text).not.toContain('ModelAccessHttpError');
    expect(text).not.toContain('gugu-models');

    expect(container!.querySelector('[data-testid="session-start-switch-model"]')).toBeNull();
    act(() => button('session-start-join-membership').click());
    expect(openMembershipPage).toHaveBeenCalledTimes(1);
    // 「我开好了」先让模型下拉重取目录(会员可能是在别处开的),再起一次。
    const refreshed = vi.fn();
    window.addEventListener('gugu:platform-models-changed', refreshed);
    act(() => button('session-start-membership-retry').click());
    window.removeEventListener('gugu:platform-models-changed', refreshed);
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('still names what happened when the model list is not there', async () => {
    invoke.mockReset().mockRejectedValue(new Error('offline'));
    await render(<SessionStartFailedView failure={failure} onRetry={() => {}} providerId="codex" />);

    const detail = container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent ?? '';
    expect(detail).toBe('This Gugu model requires a membership. Switch models or get a membership, then resend.');
    expect(detail).not.toContain('无法启动');
  });

  // #7103 咕咕这一侧没说清原因的内部故障:一句「咕咕服务出错」+ 重试,原文只进日志。
  it('says "the Gugu service returned an error" for a Gugu-side failure without a spoken reason', async () => {
    const onRetry = vi.fn();
    await render(
      <SessionStartFailedView
        failure={{ ...failure, message: "Error invoking remote method 'pty:start': Error: gugu-models:service-unavailable" }}
        onRetry={onRetry}
        providerId="codex"
        onSwitchModel={() => {}}
      />
    );
    expect(container!.querySelector('[data-reason="service-unavailable"]')).not.toBeNull();
    const detail = container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent ?? '';
    expect(detail).toBe('The Gugu service returned an error.');
    expect(container!.textContent).not.toContain('gugu-models');
    expect(container!.querySelector('[data-testid="session-start-switch-model"]')).toBeNull();
    act(() => button('session-start-retry').click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // #4657 咕咕以外(harness 起不来)不带原因码:递它的原话 + 重试。owner 12-02 msg:d7980b6d、msg:54458bdc:原话照原样,
  // 路径、会话 id 都不替换。
  it("passes on the harness's own words as they were raised, paths included", async () => {
    const onRetry = vi.fn();
    const message = 'spawn codex ENOENT at /Users/someone/.local/bin/codex\n    at ChildProcess._handle';
    await render(
      <SessionStartFailedView
        failure={{ ...failure, message }}
        onRetry={onRetry}
        providerId="codex"
        onSwitchModel={() => {}}
      />
    );
    expect(container!.querySelector('[data-reason="harness"]')).not.toBeNull();
    const detail = container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent ?? '';
    expect(detail).toBe(message);
    expect(container!.querySelector('[data-testid="session-start-switch-model"]')).toBeNull();
    act(() => button('session-start-retry').click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['timed out', 'Could not connect to ChatGPT. Check your network and try again.'],
    ['failed', 'Could not start the session. Try again.'],
  ])('keeps routing diagnostics (%s) closed under Details', async (diagnosis, summary) => {
    const message = `workspace routing discovery ${diagnosis}\ncode=-32603`;
    await render(
      <SessionStartFailedView
        failure={{ ...failure, message }}
        onRetry={() => {}}
        providerId="codex"
        onSwitchModel={() => {}}
      />
    );
    expect(container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent).toBe(summary);
    expect(container!.querySelector('details')?.open).toBe(false);
    expect(container!.querySelector('details pre')?.textContent).toBe(message);
  });

  it("keeps the session id the error names", async () => {
    const message = 'session 0b8830f3-d2a0-478d-8b51-0c8e96f2a98c workspace is not ready';
    await render(
      <SessionStartFailedView
        failure={{ ...failure, message }}
        onRetry={() => {}}
        providerId="codex"
        onSwitchModel={() => {}}
      />
    );
    const detail = container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent ?? '';
    expect(detail).toBe(message);
  });
});

describe('SessionStartFailedView — the saved model key cannot be read', () => {
  const failure: SessionStartupFailure = {
    sessionId: 'session-1', message: 'Error: gugu-models:key-unreadable', retrying: false, runtimeUpgrade: null,
  };
  const detail = () => container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent;

  it('speaks of this computer and opens its model settings', async () => {
    const onRetry = vi.fn();
    await render(<SessionStartFailedView failure={failure} onRetry={onRetry} />);
    expect(detail()).toBe(translateSessionMessage('guguCatalog.reason.key-unreadable'));
    act(() => button('session-start-model-settings').click());
    expect(openShellSettings).toHaveBeenCalledWith('model', undefined, null);
    act(() => button('session-start-retry').click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('names the other computer it runs on and opens the settings there', async () => {
    machine.id = 'study-pc';
    await render(<SessionStartFailedView failure={failure} onRetry={() => {}} />);
    expect(detail()).toBe(translateSessionMessage('guguCatalog.reason.key-unreadable-on', { device: 'Study PC' }));
    act(() => button('session-start-model-settings').click());
    expect(openShellSettings).toHaveBeenCalledWith('model', undefined, 'study-pc');
  });

  it('offers nothing to press while that computer is offline', async () => {
    machine.id = 'study-pc';
    machine.connection = 'offline';
    await render(<SessionStartFailedView failure={failure} onRetry={() => {}} />);
    expect(detail()).toBe(translateSessionMessage('guguCatalog.reason.key-unreadable-offline', { device: 'Study PC' }));
    expect(container!.querySelector('button')).toBeNull();
  });
});

// #7103 评审 F2:这一页手上没有咕咕的登录入口,给「我已登录」—— 在别处登好了回来再起一次(先清退避)。
describe('SessionStartFailedView — signed out of Gugu', () => {
  it("says so and offers \"I've signed in\", which starts the task again", async () => {
    const onRetry = vi.fn();
    await render(
      <SessionStartFailedView
        failure={{ sessionId: 'session-1', message: "Error invoking remote method 'pty:start': Error: gugu-models:signed-out", retrying: false, runtimeUpgrade: null }}
        onRetry={onRetry}
        providerId="codex"
      />
    );
    expect(container!.querySelector('[data-reason="signed-out"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent)
      .toBe(translateSessionMessage('guguCatalog.reason.signed-out'));
    const signedIn = button('session-start-signed-in-retry');
    expect(signedIn.textContent).toBe(translateSessionMessage('chat.signInDone'));
    act(() => signedIn.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('SessionStartFailedView — the model is no longer sold (#7103)', () => {
  const failure: SessionStartupFailure = {
    sessionId: 'session-1',
    message: "Error invoking remote method 'pty:start': Error: gugu-models:model-unavailable",
    retrying: false,
    runtimeUpgrade: null,
  };

  it('names the model and offers only switching models', async () => {
    const onSwitchModel = vi.fn();
    await render(
      <SessionStartFailedView failure={failure} onRetry={() => {}} providerId="codex" onSwitchModel={onSwitchModel} />
    );
    expect(container!.querySelector('[data-reason="model-unavailable"]')).not.toBeNull();
    expect(container!.textContent).toContain('Gugu GLM-5.3 is unavailable now. Switch to another model, then resend.');
    expect(container!.querySelector('[data-testid="session-start-join-membership"]')).toBeNull();
    expect(container!.querySelector('[data-testid="session-start-membership-retry"]')).toBeNull();
    act(() => button('session-start-switch-model').click());
    expect(onSwitchModel).toHaveBeenCalledTimes(1);
  });
});

describe('SessionStartFailedView — the harness version is below the floor', () => {
  it('asks for an upgrade', async () => {
    await render(
      <SessionStartFailedView
        failure={{
          sessionId: 'session-1', message: 'opencode tui requires harness runtime 1.18.23 or newer; found 1.17.0.', retrying: false,
          runtimeUpgrade: { providerId: 'opencode', installedVersion: '1.17.0', supportedFloor: '1.18.23', executable: '/u/bin/opencode' },
        }}
        onStartFresh={vi.fn()}
        onRetry={() => {}}
        providerId="opencode"
      />
    );
    expect(container!.querySelector('[data-testid="session-runtime-upgrade-open-installer"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="session-start-failure-detail"]')?.textContent).toContain('1.18.23');
  });
});

it('stops the previous terminal only on request, then waits for a separate retry', async () => {
  const retry = vi.fn();
  const failure = { sessionId: 'terminal-1', message: 'Error: gugu-models:previous-terminal', retrying: false, runtimeUpgrade: null };
  await render(<SessionStartFailedView failure={failure} onRetry={retry} />);
  expect(stop).not.toHaveBeenCalled();
  expect(container!.textContent).toContain('previous terminal');
  stop.mockRejectedValueOnce(new Error('host offline')).mockResolvedValueOnce(undefined);
  await act(async () => button('session-start-stop').click());
  expect(container!.textContent).toContain('Could not stop');
  await act(async () => button('session-start-stop').click());
  expect(stop.mock.calls).toEqual([['terminal-1'], ['terminal-1']]);
  expect(container!.querySelector('[data-testid="session-start-stop"]')).toBeNull();
  expect(retry).not.toHaveBeenCalled();
  act(() => button('session-start-retry').click());
  expect(retry).toHaveBeenCalledTimes(1);
});

describe('SessionStartFailedView — the engine no longer has the record', () => {
  const failure = {
    sessionId: 's', retrying: false, runtimeUpgrade: null,
    message: 'Agent session failed to resume thread t (exit code 1). Retry restoring this task; if the original thread was deleted, start a new task.',
  } as SessionStartupFailure;

  it('says so and continues in a new engine session, with the retry kept beside it', async () => {
    const retry = vi.fn();
    const startFresh = vi.fn().mockRejectedValueOnce(new Error('the machine refused')).mockResolvedValue(undefined);
    await render(<SessionStartFailedView failure={failure} onRetry={retry} onStartFresh={startFresh} />);
    expect(button('session-start-failure-detail').textContent).toBe(translateSessionMessage('transcript.condition.providerSessionMissing'));
    expect(button('session-start-fresh').textContent).toBe(translateSessionMessage('transcript.condition.startFresh'));

    await act(async () => { button('session-start-fresh').click(); });
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain('the machine refused');
    await act(async () => { button('session-start-fresh').click(); });
    expect(startFresh).toHaveBeenCalledTimes(2);
    expect(container!.querySelector('[role="alert"]')).toBeNull();

    button('session-start-retry').click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('disables both actions while a resume is pending', async () => {
    await render(<SessionStartFailedView failure={{ ...failure, retrying: true }} onRetry={vi.fn()} onStartFresh={vi.fn()} />);
    expect(button('session-start-fresh').disabled).toBe(true);
    expect(button('session-start-retry').disabled).toBe(true);
  });

  it('leaves a failure with a reason of its own as it is', async () => {
    await render(<SessionStartFailedView failure={{ ...failure, message: 'Error: gugu-models:membership-required' }} onRetry={vi.fn()} onStartFresh={vi.fn()} />);
    expect(container!.querySelector('[data-testid="session-start-fresh"]')).toBeNull();
  });
});
