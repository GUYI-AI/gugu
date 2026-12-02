// @vitest-environment jsdom
import { act, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConversationScrollMemory } from '../../../../apps/desktop/src/components/chat/useConversationScrollMemory';
import type { FlowListHandle } from '../../../../apps/desktop/src/lib/flowList';
import type { ViewPanel } from '../../../../apps/desktop/src/lib/viewStateTable';
import { createReactHarness } from '../../../support/testHarness';

const saved = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../../apps/desktop/src/lib/viewStateTable', () => ({
  readViewState: (panel: ViewPanel) => saved.get(JSON.stringify(panel)) ?? {},
  writeViewState: (panel: ViewPanel, value: unknown) => { saved.set(JSON.stringify(panel), value); },
  clearViewState: (panel: ViewPanel) => { saved.delete(JSON.stringify(panel)); },
  showConversation: () => {},
}));

type ScrollMemory = ReturnType<typeof useConversationScrollMemory>;
const messageIds = ['target'];
const setFollowingTail = vi.fn();

function Probe({ chatId, onRead }: { chatId: string; onRead: (memory: ScrollMemory) => void }) {
  const listRef = useRef<FlowListHandle | null>(null);
  const isAtBottomRef = useRef(true);
  onRead(useConversationScrollMemory({
    listRef, chatId, viewportKey: 'main', activationKey: chatId, enabled: true, messageIds, isAtBottomRef, setFollowingTail,
  }));
  return null;
}

describe('conversation scroll memory', () => {
  let harness: ReturnType<typeof createReactHarness>;
  let memory: ScrollMemory;

  beforeEach(() => {
    saved.clear();
    setFollowingTail.mockClear();
    harness = createReactHarness();
  });

  afterEach(() => { harness.cleanup(); vi.useRealTimers(); });

  const open = (chatId: string) => harness.render(<Probe chatId={chatId} onRead={result => { memory = result; }} />);

  it('lets a wheel action settle a reveal before the restore loop can move the reader again', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const viewport = document.createElement('div');
    Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 500 } });
    viewport.scrollTop = 30;
    const row = document.createElement('div');
    row.dataset.msgId = 'target';
    viewport.append(row);
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200));
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 130 - viewport.scrollTop, 300, 24));
    await open('chat-a');
    await act(async () => { memory.setScrollerRef(viewport); });

    let revealed: Promise<void> | undefined;
    await act(async () => { revealed = memory.revealMessage('target'); });
    expect(memory.isPreservingPosition()).toBe(true);
    expect(viewport.scrollTop).toBe(60);

    await act(async () => {
      viewport.scrollTop = 75;
      viewport.dispatchEvent(new WheelEvent('wheel'));
      await vi.advanceTimersByTimeAsync(100);
    });
    await expect(revealed).resolves.toBeUndefined();
    expect(memory.isPreservingPosition()).toBe(false);
    expect(viewport.scrollTop).toBe(75);
  });

  it('rejects an unfinished reveal as a cancellation when the conversation changes', async () => {
    await open('chat-a');
    let rejected: Promise<unknown> | undefined;
    await act(async () => {
      rejected = expect(memory.revealMessage('target')).rejects.toMatchObject({ name: 'AbortError' });
    });
    await open('chat-b');
    await rejected;
    expect(memory.hasSavedOffBottomPosition()).toBe(false);
  });
});
