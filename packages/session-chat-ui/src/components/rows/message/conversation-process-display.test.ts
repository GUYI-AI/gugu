// @vitest-environment jsdom
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { createChatCaches } from '@session-chat/core/caches';
import type { MeasureCtx } from '@session-chat/core/define';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import { ViewShownContext } from '@session-chat/view-visibility';
import { ConversationProcess } from './ConversationProcess';

type Process = Parameters<typeof ConversationProcess>[0]['process'];
let dispose: (() => void) | undefined;

function mount(process: Process, commands: ChatCommands = {}) {
  const [shown, setShown] = createSignal(true);
  const host = document.createElement('div');
  const caches = createChatCaches();
  const ctx: MeasureCtx = {
    theme: DEFAULT_THEME,
    width: 640,
    caches,
    isCollapsed: () => false,
    expanded: () => false,
  };
  document.body.appendChild(host);
  const unmount = render(
    () => ViewShownContext.Provider({
      value: shown,
      get children() {
        return CommandsContext.Provider({
          value: () => commands,
          get children() {
            return ConversationProcess({ process, anchorId: 'turn', expanded: false, measureCtx: () => ctx });
          },
        });
      },
    }),
    host,
  );
  dispose = () => {
    unmount();
    host.remove();
    caches.clearAll();
  };
  const button = host.querySelector('button');
  if (!button) throw new Error('process button did not mount');
  return { button, setShown };
}

beforeEach(() => vi.stubGlobal('OffscreenCanvas', class {
  getContext() {
    return { font: '', measureText: (text: string) => ({ width: text.length * 7 }) };
  }
}));
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('conversation process display', () => {
  it('pauses the timer while hidden and reads current elapsed time when shown', () => {
    vi.useFakeTimers({ now: 10_000 });
    const { button, setShown } = mount({ id: 'live', live: true, startedAt: 5_000, idleMs: 1_000, toggleId: 'after-resume' });
    expect(button.textContent).toContain('4s');
    expect(button.dataset.collapseId).toBe('after-resume');

    vi.advanceTimersByTime(1_000);
    expect(button.textContent).toContain('5s');
    setShown(false);
    vi.advanceTimersByTime(3_000);
    expect(button.textContent).toContain('5s');

    setShown(true);
    expect(button.textContent).toContain('8s');
  });

  it('a placeholder head (a sent input with nothing run yet) says what the single-column head says, with no clock', () => {
    vi.useFakeTimers({ now: 10_000 });
    const { button } = mount({ id: 'pending', live: true, sending: true, placeholder: true, starting: 'starting:engine', empty: true });
    const words = button.textContent ?? '';
    vi.advanceTimersByTime(3_000);
    expect(button.textContent).toBe(words);
    expect(words).not.toMatch(/\d+s/);
    expect(words).not.toContain('Thinking and working');
    expect(words).toBe('Sending · starting engine');
    expect(button.getAttribute('aria-label')).toBe(words);
    expect(button.hasAttribute('title')).toBe(false);
  });

  it('reads a host notice on an empty completed process and omits its disclosure', () => {
    const { button } = mount(
      { id: 'complete', startedAt: Infinity, endedAt: 10_000, empty: true },
      { conversationProcessNotice: () => ({ id: 'notice', text: 'No changes were applied' }) },
    );

    expect(button.disabled).toBe(true);
    expect(button.hasAttribute('data-collapse-id')).toBe(false);
    expect(button.hasAttribute('aria-expanded')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('No changes were applied');
    expect(button.querySelector('[data-agent-conversation-message="notice"]')?.textContent).toBe('No changes were applied');
    expect(button.textContent).not.toContain('Infinity');
  });
});
