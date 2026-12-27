import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createChatContext, createChatState, type ChatView, type TranscriptTurn } from '@gugu/session-chat-ui';
import { addNativeReplies, nativeReadAliases, nativeReplyKeys, seeNativeReplies, unreadNativeMessages } from '@gugu/session-core/session-record/native-read';
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { loadChatUi } from '@renderer/lib/chat/chat-transcript';
import { useNativeConversationRead } from '@/hooks/useNativeConversationRead';
import { dmMessageIdsByItem, visibleDmMessageIds } from '@/components/chat/agent-dm-read';
import { updateDeviceSessions, removeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';

const rpc = vi.hoisted(() => ({ visible: vi.fn() }));
vi.mock('@/session/renderer/lib/ipc', () => ({ rpc: {}, rpcOn: () => ({ sessionTimeline: { sessionVisible: rpc.visible } }), events: { on: () => () => {} }, onMachineEvent: () => () => {}, routeMachine: () => {} }));
vi.mock('@/platform', () => ({ platform: { kind: 'electron', capabilities: { sessionHost: true } } }));

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); removeDeviceSessions('host'); rpc.visible.mockReset(); });

it('acknowledges a closed visible activity through its original ids without opening its bubbles or reading a hidden page', async () => {
  const context = createChatContext({ locale: () => 'en-US',
    actor: address => address === 'user:11111111-1111-4111-8111-111111111111' ? { id: address, name: 'Peer', type: 'agent' } : null });
  const state = createChatState(context);
  const incoming = (n: number): TranscriptTurn => ({ id: `a${n}`, seq: n, initiator: 'agent', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: `incoming${n}`, seq: 0, role: 'user', text: `<gugu_delivery route="chat" from="Peer" from_id="user:11111111-1111-4111-8111-111111111111" from_type="agent" chat="group" msg="msg:${n}"><![CDATA[Agent update ${n}]]></gugu_delivery>` },
  ] });
  state.transcript.history.seed([incoming(1), incoming(2)]);
  const harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;width:390px;height:700px;display:flex';
  cleanup = () => { harness.cleanup(); state.dispose(); context.dispose(); };
  const visible = vi.fn();
  const reader = (shown: boolean) => <AgentConversationView context={context} state={state} shown={shown}
    style={{ position: 'absolute', inset: 0 }} onVisibleItems={visible} />;
  await loadChatUi();
  await harness.render(reader(false));
  await until('closed semantic header mounts', () => !!harness.container.querySelector('[data-agent-activity]'));
  expect(visible).not.toHaveBeenCalled();
  await harness.render(reader(true));
  await until('semantic row acknowledges its two original messages', () => visible.mock.calls.some(([ids]) => ids.includes('incoming1') && ids.includes('incoming2')));
  expect(harness.container.querySelector('[data-agent-conversation-message="incoming1"]')).toBeNull();
  expect(harness.container.querySelector('[data-agent-activity]')?.getAttribute('data-expanded')).toBe('false');
});
const id = (index: number) => `s:turn:s1:message:msg_reply_${index}`;
function fixture(count = 1) {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  state.transcript.history.seed([{ id: 't', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Please investigate.' },
    ...Array.from({ length: count }, (_, index) => ({ kind: 'message', id: id(index), seq: index + 1, role: 'assistant', text: `Intermediate update ${index}` })),
    { kind: 'mcp-tool-call', id: 'send', seq: count + 1, toolCallId: 'send', title: 'message_send', server: 'gugu', tool: 'message_send', status: 'done',
      rawInput: JSON.stringify({ chat_id: 'elsewhere', text: 'Investigation sent.' }), rawOutput: 'sent (id=msg:11111111-1111-4111-8111-111111111111)' },
  ] } as TranscriptTurn]);
  const harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;width:760px;height:700px;display:flex';
  cleanup = () => { harness.cleanup(); state.dispose(); context.dispose(); };
  return { context, state, harness };
}

// The entry page as the phone and the desktop wire it: the journal holds every reply of the turn, narration too.
const sendId = '11111111-1111-4111-8111-111111111111';
it('keeps a reply that finished in front of the reader as one closed line, which reads what was said inside it', async () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  const harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;width:390px;height:700px;display:flex';
  cleanup = () => { harness.cleanup(); state.dispose(); context.dispose(); };
  const call = (name: string, seq: number) => ({ kind: 'mcp-tool-call', id: name, seq, toolCallId: name, title: 'read', server: 'x', tool: 'read', status: 'done' });
  const turn = (finished: boolean) => ({ id: 't', seq: 1, initiator: 'user', startedAt: 1_000, ...(finished ? { endedAt: 42_000, outcome: { kind: 'done' } } : {}), items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Please investigate.' },
    { kind: 'message', id: id(0), seq: 1, role: 'assistant', text: 'Reading the note first.' },
    { kind: 'mcp-tool-call', id: 'send', seq: 2, toolCallId: 'send', title: 'message_send', server: 'gugu', tool: 'message_send', status: 'done',
      rawInput: JSON.stringify({ chat_id: 'elsewhere', text: 'Halfway there.' }), rawOutput: `sent (id=msg:${sendId})` },
    { kind: 'message', id: id(1), seq: 3, role: 'assistant', text: 'Checking the second source.' },
    call('second', 4),
    ...(finished ? [{ kind: 'message', id: id(2), seq: 5, role: 'assistant', text: 'Here is the answer.' }] : []),
  ] }) as TranscriptTurn;
  let journal = addNativeReplies({}, []);
  const publish = () => updateDeviceSessions('host', { cached: false, sessions: [{ conversationId: 's', nativeInputVersion: 1,
    nativeUnreadKeys: unreadNativeMessages(journal), nativeUnreadAliases: nativeReadAliases(journal) } as never] });
  rpc.visible.mockImplementation(async ({ itemIds }: { itemIds: string[] }) => {
    await act(async () => { journal = seeNativeReplies(journal, itemIds); publish(); });
    return { unreadKeys: unreadNativeMessages(journal) };
  });
  publish();
  const seen = new Set<string>();
  function Reader({ shown }: { shown: boolean }) {
    const reading = useNativeConversationRead('host', 's', shown, () => {
      const active = state.transcript.state.activeTurnSnapshot;
      return [...state.transcript.state.committedTurns, ...(active ? [active] : [])];
    });
    return <AgentConversationView context={context} state={state} shown={shown} style={{ position: 'absolute', inset: 0 }}
      onVisibleItems={ids => { ids.forEach(item => seen.add(item)); reading.onVisibleItems(ids); }} />;
  }
  const lines = () => [...harness.container.querySelectorAll<HTMLButtonElement>('[data-conversation-process]')];
  await loadChatUi();
  state.transcript.activeTurn.set(turn(false), 'generating');
  await harness.render(<Reader shown />);
  await until('the running work is open', () => lines().at(-1)?.getAttribute('aria-expanded') === 'true');
  await act(async () => {
    state.transcript.activeTurn.set(turn(true), 'generating');
    state.transcript.activeTurn.commit();
    journal = addNativeReplies(journal, nativeReplyKeys(turn(true)));
    publish();
  });
  await until('every reply of the turn is read', () => unreadNativeMessages(journal).length === 0);
  // The message the agent sent is its own bubble outside the closed lines, so its chat message is read from the bubble.
  const dmIds = dmMessageIdsByItem([turn(true)]);
  await until('the sent message is read', () => visibleDmMessageIds([...seen], dmIds, [{ id: sendId } as never]).includes(sendId));
  expect(lines().map(line => line.getAttribute('aria-expanded'))).toEqual(['false', 'false']);

  await userEvent.click(lines()[1]!);
  await until('the reader opened the line', () => lines()[1]!.getAttribute('aria-expanded') === 'true');
  await harness.render(<Reader shown={false} />);
  await harness.render(<Reader shown />);
  expect(lines().map(line => line.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
});

it('does not report narration clipped by the process viewport until that row is scrolled into view', async () => {
  const { context, state, harness } = fixture(24);
  state.viewState.setCollapsed('t:process', true);
  const visible = new Set<string>();
  let view!: ChatView;
  const onReady = (ready: ChatView) => { view = ready; };
  const onVisibleItems = (ids: readonly string[]) => ids.forEach(id => visible.add(id));
  const reader = (shown: boolean) => <AgentConversationView context={context} state={state} shown={shown} style={{ position: 'absolute', inset: 0 }} onReady={onReady} onVisibleItems={onVisibleItems} />;
  await loadChatUi();
  // Position the retained reader before enabling acknowledgements: the initial
  // page can genuinely expose row 0 while the fixture waits for mounting.
  await harness.render(reader(false));
  await until('the process viewport mounts', () => !!view && !!harness.container.querySelector('[data-slot="conversation-process-steps"]'));
  await act(async () => { view.scrollToItem(id(23), { align: 'end' }); });
  await until('the first narration is clipped and the last narration is readable', () => {
    const process = harness.container.querySelector('[data-slot="conversation-process-steps"]')?.getBoundingClientRect();
    const first = harness.container.querySelector(`[data-agent-conversation-message="${id(0)}"]`)?.getBoundingClientRect();
    const last = harness.container.querySelector(`[data-agent-conversation-message="${id(23)}"]`)?.getBoundingClientRect();
    return !!process && !!last && last.height > 0 && last.bottom <= process.bottom && last.top >= process.top
      && (!first || first.bottom <= process.top);
  });
  expect(visible.size).toBe(0);
  await harness.render(reader(true));
  await until('a visible narration confirms the observer ran', () => visible.has(id(23)));
  expect(visible.has(id(0))).toBe(false);
  await act(async () => { view.scrollToItem(id(0), { align: 'start' }); });
  await until('the targeted inner row is really readable', () => visible.has(id(0)));
});

it('does not move a retained reader to the replies that arrived while its page was hidden', async () => {
  const { context, state, harness } = fixture(3);
  let journal = addNativeReplies({}, []);
  const publish = () => updateDeviceSessions('host', { cached: false, sessions: [{ conversationId: 's', nativeInputVersion: 1,
    nativeUnreadKeys: unreadNativeMessages(journal), nativeUnreadAliases: { msg_reply_9: id(9) } } as never] });
  rpc.visible.mockImplementation(async () => ({ unreadKeys: unreadNativeMessages(journal) }));
  publish();
  let view: ChatView | undefined;
  function Reader({ shown }: { shown: boolean }) {
    const reading = useNativeConversationRead('host', 's', shown, () => state.transcript.state.committedTurns);
    return <AgentConversationView context={context} state={state} shown={shown} style={{ position: 'absolute', inset: 0 }} onVisibleItems={reading.onVisibleItems}
      onReady={(ready) => { view = ready; }} />;
  }
  await loadChatUi();
  await harness.render(<Reader shown />);
  await until('the reader is ready', () => !!view && !!harness.container.querySelector('[data-agent-conversation-message]'));
  const reveal = vi.spyOn(view!, 'revealItem');
  await harness.render(<Reader shown={false} />);
  // The agent keeps replying while the page is behind another rail section; nobody reads it there.
  await act(async () => {
    state.transcript.history.append([{ id: 't2', seq: 2, initiator: 'agent', outcome: { kind: 'done' }, items: [
      { kind: 'message', id: id(9), seq: 1, role: 'assistant', text: 'Arrived while away' },
    ] } as TranscriptTurn]);
    journal = addNativeReplies(journal, [id(9)]);
    publish();
  });
  expect(unreadNativeMessages(journal), 'the reply that arrived while away was not unread, so this asserts nothing').toEqual([id(9)]);
  await harness.render(<Reader shown />);
  // Its acknowledgement runs on the same shown-page tick as the landing retry, so by then a landing would have happened.
  await until('the reply that arrived while away is read where it is', () =>
    rpc.visible.mock.calls.some(([request]) => (request as { itemIds: string[] }).itemIds.includes(id(9))));
  expect(reveal).not.toHaveBeenCalled();
});

it('pauses acknowledgements when the document is hidden and resumes on visibility change', async () => {
  const { context, state, harness } = fixture();
  const visible = vi.fn<(ids: readonly string[]) => void>();
  let view: ChatView | undefined;
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  try {
    await loadChatUi();
    await harness.render(<AgentConversationView context={context} state={state} style={{ position: 'absolute', inset: 0 }}
      onReady={ready => { view = ready; }} onVisibleItems={visible} />);
    await until('the conversation view is ready', () => !!view);
    await act(async () => {
      view?.revealItem(id(0));
      view?.scrollToItem(id(0), { align: 'end' });
    });
    const readNarration = () => visible.mock.calls.some(([ids]) => ids.includes(id(0)));
    await until('the narration qualifies for acknowledgement', readNarration);

    visibility.mockReturnValue('hidden');
    visible.mockClear();
    harness.container.querySelector('[data-agent-conversation]')!.dispatchEvent(new Event('scroll'));
    await new Promise<void>(done => requestAnimationFrame(() => done()));
    expect(visible).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await until('the narration is acknowledged again after the visibility event', readNarration);
  } finally {
    visibility.mockRestore();
  }
});

it('keeps the older-window recovery action enabled at its local bottom', async () => {
  const { context, state, harness } = fixture();
  const returnToLatest = vi.fn();
  const reader = (older: boolean) => <AgentConversationView context={context} state={state}
    style={{ position: 'absolute', inset: 0 }}
    composerContent={<div style={{ height: 48 }}>Composer</div>}
    onReturnToLatest={older ? returnToLatest : undefined} />;
  const recovery = () => harness.container.querySelector<HTMLButtonElement>('[data-slot="aui-thread-scroll-to-bottom"] button');
  await loadChatUi();
  await harness.render(reader(true));
  await until('the composer recovery button can return to the newest history', () => recovery()?.disabled === false);
  await userEvent.click(recovery()!);
  expect(returnToLatest).toHaveBeenCalledOnce();
  await harness.render(reader(false));
  await until('the same button is disabled at the newest history bottom', () => recovery()?.disabled === true);
});
