// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { AUX_WINDOW_FOCUS } from '@shared/aux-window';
import { focusConversationWindow } from './focus-conversation-window';

const host = vi.hoisted(() => ({ invoke: vi.fn(), desktop: true }));
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => host.desktop ? { invoke: host.invoke } : null }));
afterEach(() => { host.invoke.mockReset(); host.desktop = true; });

it.each(['', 'gugu-aux:7'])('asks the native owner to raise the existing window %s', (name) => {
  const focus = vi.fn();
  focusConversationWindow({ name, focus } as unknown as Window);
  expect(host.invoke).toHaveBeenCalledWith(AUX_WINDOW_FOCUS, name);
  expect(focus).not.toHaveBeenCalled();
});

it('uses the browser window API on the web', () => {
  host.desktop = false;
  const focus = vi.fn();
  focusConversationWindow({ name: 'gugu-aux:7', focus } as unknown as Window);
  expect(focus).toHaveBeenCalledOnce();
  expect(host.invoke).not.toHaveBeenCalled();
});
