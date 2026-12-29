import { act } from 'react';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { platform } from '@/platform';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import { GithubDeviceFlowModal } from '@renderer/lib/components/github-device-flow-modal';
import { githubAuthDeviceCodeChannel } from '@shared/events/githubEvents';

const fixture = vi.hoisted(() => ({
  open: vi.fn(),
  listeners: new Map<unknown, (value: unknown) => void>(),
}));
vi.mock('@renderer/lib/ipc', async importOriginal => {
  const original = await importOriginal<typeof import('@renderer/lib/ipc')>();
  const app = new Proxy(original.rpc.app, {
    get: (target, key) => key === 'openExternal' ? fixture.open : Reflect.get(target, key),
  });
  return {
    ...original,
    rpc: new Proxy(original.rpc, { get: (target, key) => key === 'app' ? app : Reflect.get(target, key) }),
    events: { ...original.events, on(channel: unknown, listener: (value: unknown) => void) {
      fixture.listeners.set(channel, listener);
      return () => fixture.listeners.delete(channel);
    } },
  };
});
vi.mock('@renderer/lib/providers/github-context-provider', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/lib/providers/github-context-provider')>(),
  cancelGithubConnect: vi.fn(),
}));

it('opens the device page only on request, and Enter on Cancel is not one', async () => {
  const harness = createReactHarness();
  const close = vi.fn();
  vi.spyOn(platform, 'writeClipboardText').mockResolvedValue();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  try {
    await harness.render(<SessionLocalizationProvider><Dialog open><DialogContent>
      <GithubDeviceFlowModal onClose={close} onSuccess={vi.fn()} />
    </DialogContent></Dialog></SessionLocalizationProvider>);
    await act(async () => {
      fixture.listeners.get(githubAuthDeviceCodeChannel)!({ userCode: 'fixture', verificationUri: 'https://example.invalid/', expiresIn: 120 });
    });
    const cancel = document.querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button')!;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(fixture.open).not.toHaveBeenCalled();
    const open = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button')].at(-1)!;
    await act(async () => { open.click(); });
    expect(fixture.open).toHaveBeenCalledExactlyOnceWith('https://example.invalid/');
    fixture.open.mockClear();
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...init }));
    }
    expect(fixture.open).not.toHaveBeenCalled();
    cancel.focus();
    await act(async () => { await userEvent.keyboard('{Enter}'); });
    expect(close).toHaveBeenCalledOnce();
    expect(fixture.open).not.toHaveBeenCalled();
  } finally {
    harness.cleanup();
    vi.useRealTimers();
  }
});
