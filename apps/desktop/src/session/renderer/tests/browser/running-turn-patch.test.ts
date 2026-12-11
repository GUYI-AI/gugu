/**
 * The running turn on the session page, with the client build of Solid (the node projects load its server build, whose
 * `reconcile` replaces every item): a push that only adds to the turn leaves the rows already drawn as they are.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext, createChatView, type TranscriptTurn } from '@gugu/session-chat-ui';
import { host, installAcpChatStoreHost } from '@renderer/features/sessions/acp/acp-chat-store.test-host';
import type { TimelineRuntime } from '@gugu/session-core/session-record/contract';
import { until } from '../../../../../../../tests/support/awaitCondition';

vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: () => {} }));
installAcpChatStoreHost();
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

const finished: TranscriptTurn = { id: 'a', seq: 0, initiator: 'user', startedAt: 0, endedAt: 50, outcome: { kind: 'done' },
  items: [{ kind: 'message', id: 'a:m', seq: 0, role: 'user', text: 'one', at: 0 }] };
const running = (...replies: string[]): TranscriptTurn => ({ id: 'runtime-1', seq: 1, initiator: 'user', startedAt: 100, items: [
  { kind: 'message', id: 'runtime-1:m', seq: 0, role: 'user', text: 'go', at: 100 },
  ...replies.map((text, at) => ({ kind: 'message' as const, id: `runtime-1:r${at}`, seq: at + 1, role: 'assistant' as const, text, at: 150 + at })),
] });
const runtime: TimelineRuntime = { lifecycle: 'working', activeTurnId: 'runtime-1', generating: true, backgroundCommandTaskIds: [], backgroundAgentCount: 0 };

async function opened(turn: TranscriptTurn) {
  host.show([finished, turn], runtime);
  const store = new AcpChatStore('s', 'p');
  cleanup.push(() => store.dispose());
  const internal = store as unknown as { _historyGeneration: number; _openHistory(generation: number): Promise<void> };
  await internal._openHistory(internal._historyGeneration);
  return store;
}

it('keeps every item a push did not change', async () => {
  const { transcript } = (await opened(running('first'))).chatState;
  const items = [...transcript.activeTurn.get()!.items];
  host.show([finished, running('first', 'second')], runtime);
  const after = transcript.activeTurn.get()!.items;
  expect(after.map(item => item.id)).toEqual(['runtime-1:m', 'runtime-1:r0', 'runtime-1:r1']);
  expect(after[0]).toBe(items[0]);
  expect(after[1]).toBe(items[1]);
});

it('draws the new words of the rows it patched, and their new height', async () => {
  const store = await opened(running('first', 'second'));
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const parent = document.createElement('div');
  parent.style.cssText = 'position:fixed;inset:0;width:800px;height:700px';
  document.body.append(parent);
  const view = createChatView({ context, state: store.chatState, parent });
  cleanup.push(() => { view.dispose(); context.dispose(); parent.remove(); });
  const words = (text: string) => [...parent.querySelectorAll('*')].find(one => !one.children.length && one.textContent?.trim() === text);
  const bubble = () => parent.querySelector('[data-conversation-body="assistant"]')!;
  // The earlier reply is one line of the process, the latest one its own bubble.
  await until('both replies are drawn', () => !!words('first') && !!words('second'));
  const height = bubble().getBoundingClientRect().height;
  host.show([finished, running('first, longer', 'second\n\nthird\n\nfourth')], runtime);
  await until('both replies show their new words', () => !!words('first, longer') && !!words('fourth'));
  expect(words('first')).toBeUndefined();
  await until('the bubble is as tall as its words', () => bubble().getBoundingClientRect().height > height
    && bubble().getBoundingClientRect().bottom >= words('fourth')!.getBoundingClientRect().bottom);
});
