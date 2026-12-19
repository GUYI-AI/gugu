import { EventEmitter } from 'node:events';
import { it, expect, vi } from 'vitest';
import { BrowserWebContentsRegistry } from './browser-webcontents-registry';
import type { PageTarget } from './server-session-browser';

vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

function target() {
  return Object.assign(new EventEmitter(), { isDestroyed: () => false }) as unknown as PageTarget;
}

it('binds a target only to the owning conversation and keeps replacements when the old one closes', () => {
  const registry = new BrowserWebContentsRegistry();
  const chat = { kind: 'chat' as const, chatId: 'chat' };
  const task = { kind: 'session' as const, sessionId: 'task' };
  const partition = 'persist:gugu-browser-profile';
  const first = target(), replacement = target();
  expect(() => registry.bind('page', first)).toThrow('closed');
  registry.registerSession({ browserId: 'page', partition, conversation: chat });
  registry.bind('page', first);
  expect(registry.browserForConversation('page', task)).toBeUndefined();
  expect(registry.browserForConversation('page', chat)).toBe(first);
  expect(registry.browsersOfSession('task')).toEqual([]);
  registry.bind('page', replacement);
  first.emit('destroyed');
  expect(registry.target('page')).toBe(replacement);
  registry.unregisterSession('page');
  expect(registry.target('page')).toBeUndefined();
  expect(registry.registeredPartitions.size).toBe(0);
});

it('restoring another page keeps the selected tab first', () => {
  const registry = new BrowserWebContentsRegistry();
  for (const browserId of ['first', 'second', 'third']) {
    registry.registerSession({ browserId, sessionId: 's', partition: 'persist:gugu-browser-profile' });
    registry.bind(browserId, target());
    if (browserId === 'second') registry.setActiveBrowser(browserId);
  }
  expect(registry.browsersOfSession('s')[0]?.browserId).toBe('second');
  expect(registry.getActiveBrowser()).toBe('second');
});
function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const originalProcess = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  vi.stubGlobal('navigator', {
    platform: platform === 'darwin' ? 'MacIntel' : 'Linux x86_64',
    userAgent: platform,
  })
  try {
    return run()
  } finally {
    if (originalProcess) Object.defineProperty(process, 'platform', originalProcess)
    vi.unstubAllGlobals()
  }
}

it('shares configured native shortcut forwarding with an App guest without consuming its other keys', () => {
  const registry = withPlatform('darwin', () => new BrowserWebContentsRegistry());
  const contents = new EventEmitter();
  withPlatform('darwin', () => registry.setKeyboardSettings({ vimNavigation: true, 'app.navigateBack': 'Mod+[' }));
  const ownTab = vi.fn((id: string) => id === 'app.navigateBack' || id === 'app.navigateForward');
  registry.bindAppShortcuts(contents as never, ownTab);
  const back = { preventDefault: vi.fn() };
  contents.emit('before-input-event', back, { type: 'keyDown', key: '[', meta: true });
  expect(ownTab).toHaveBeenCalledWith('app.navigateBack');
  expect(back.preventDefault).toHaveBeenCalledOnce();
  registry.setKeyboardSettings({ 'app.navigateBack': null });
  const disabled = { preventDefault: vi.fn() };
  contents.emit('before-input-event', disabled, { type: 'keyDown', key: '[', meta: true });
  expect(disabled.preventDefault).not.toHaveBeenCalled();
  const ordinary = { preventDefault: vi.fn() };
  contents.emit('before-input-event', ordinary, { type: 'keyDown', key: 'a' });
  expect(ordinary.preventDefault).not.toHaveBeenCalled();
});
