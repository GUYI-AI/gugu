/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { batch } from 'solid-js';
import { textFilePatch } from '@gugu/session-core/lib';
import type { ChatItem } from '../model';
import { createChatContext } from '../chat-context';
import { createChatState } from '../state/chat-state';
import { createChatView } from '../chat-view';
import type { ChatMessage, TranscriptTurn } from '../model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const peer = 'user:11111111-1111-4111-8111-111111111111';
const me = '22222222-2222-4222-8222-222222222222';
const delivery = (id: string, body = 'Agent update', type = 'agent') => ({ kind: 'message' as const, id, seq: 0, role: 'user' as const, text:
  `<gugu_delivery route="chat" from="d3" from_id="${type === 'agent' ? peer : `user:${me}`}" from_type="${type}" chat="group" chat_kind="group" msg="msg:${id}"><![CDATA[${body}]]></gugu_delivery>` });
const ordinary = (id: string, role: 'user' | 'assistant' = 'assistant'): ChatMessage => ({ kind: 'message', id, seq: 0, role, text: id });
const turn = (id: string, items: ChatMessage[]): TranscriptTurn => ({ id, seq: 0, initiator: 'user', outcome: { kind: 'done' }, items: items as TranscriptTurn['items'] });
const cleanup: Array<() => void> = [];
afterEach(async () => { while (cleanup.length) cleanup.pop()?.(); await cdp().send('Emulation.setEmulatedMedia', { features: [] }); });

async function mount(width: number, records = [turn('in', [delivery('incoming')]), turn('panel', [ordinary('Panel answer')])], navigation = false) {
  await page.viewport(Math.max(width, 390), 720);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 },
    actor: id => id === peer ? { id, type: 'agent', name: 'd3' } : null,
    selfIdentity: () => ({ userId: me, displayName: 'Owner', guguNumber: null }), chatName: () => 'gugu', chatKind: id => id === 'topic' ? 'topic' : 'group' });
  const state = createChatState(context);
  state.transcript.history.seed(records);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;height:600px`;
  const open = vi.fn();
  const create = () => createChatView({ context, state, parent: host, commands: navigation ? { onOpenSender: open } : {} });
  let view = create();
  view.scrollToTop();
  cleanup.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const head = () => host.querySelector<HTMLElement>('[data-agent-activity]');
  const button = () => head()!.querySelector<HTMLButtonElement>(navigation ? '[data-activity-preview]' : '[data-collapse-id]')!;
  await until('activity header mounted', () => !!head());
  await untilStable('initial geometry settled', () => [host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height]);
  return { host, state, head, button, open, get view() { return view; },
    remount: () => { view.dispose(); view = create(); }, scroll: () => host.querySelector<HTMLElement>('[data-chat-scroll]')! };
}

describe('approved A2A activity', () => {
  it('folds the producing activity with its edited file and preview, then restores both on open', async () => {
    const items: ChatItem[] = [delivery('with-file'),
      { kind: 'diff', id: 'owned-edit', status: 'done', patches: [textFilePatch('/work/owned.md', null, 'ready')] },
      { kind: 'mcp-tool-call', id: 'owned-preview', seq: 2, toolCallId: 'owned-preview', title: 'Open preview', server: 'gugu', tool: 'session_open_in_tab',
        status: 'done', rawInput: '{"path":"/work/preview.html"}', outputText: '{"opened":true,"path":"/work/preview.html"}' }];
    const records = [{ ...turn('with-file', []), items: items as TranscriptTurn['items'] }, turn('after-file', [delivery('after-file')])];
    const t = await mount(390, records);
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.host.querySelector('[data-slot="file-change-summary"]')).toBeNull();
    expect(t.host.textContent).not.toContain('preview.html');
    t.button().click();
    await until('owned artifacts open inside the original activity', () => !!t.host.querySelector('[data-slot="file-change-summary"]') && !!t.host.textContent?.includes('preview.html'));
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.host.textContent).toContain('owned.md');
    t.button().click();
    await until('owned artifacts collapse again', () => !t.host.querySelector('[data-slot="file-change-summary"]'));
    expect(t.host.textContent).not.toContain('preview.html');
    expect(t.head()!.textContent).toContain('Received 2 · Sent 0');
  });
  it('combines tool-only incoming turns while preserving their original process on open', async () => {
    const records = ['one', 'two'].map((id, seq): TranscriptTurn => ({ ...turn(id, [delivery(`${id}-input`)]), seq, items: [delivery(`${id}-input`),
      { kind: 'mcp-tool-call', id: `${id}-read`, toolCallId: `${id}-read`, seq: 1, title: 'Read history', server: 'gugu', tool: 'message_history', status: 'done', rawInput: '{"chat_id":"group"}', outputText: '[]' }] }));
    const t = await mount(800, records);
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.head()!.textContent).toContain('Received 2 · Sent 0');
    const before = t.scroll().scrollHeight;
    t.button().click();
    await until('both original inputs are visible', () => !!t.host.querySelector('[data-user-card="one-input"]') && !!t.host.querySelector('[data-user-card="two-input"]'));
    expect(t.host.querySelectorAll('[data-slot="turn-process"]')).toHaveLength(2);
    t.button().click();
    await untilStable('one activity shrinks back', () => t.scroll().scrollHeight);
    expect(t.scroll().scrollHeight).toBe(before);
  });

  // Owner 2026-11-27 05:35: a turn stopped to take a new message is not disclosed, and its row split one group into several.
  it('draws no row for a turn stopped to take a new message and keeps the received messages one group', async () => {
    const interrupted = { kind: 'cancelled' as const, reason: 'interrupted_for_message' as const };
    const records = ['one', 'two', 'three'].map((id, seq): TranscriptTurn => ({ ...turn(id, [delivery(`${id}-input`)]), seq,
      ...(id === 'three' ? {} : { outcome: interrupted }) }));
    const t = await mount(800, records);
    expect(t.host.querySelector('[data-slot="turn-outcome"]')).toBeNull();
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.head()!.textContent).toContain('Received 3 · Sent 0');
    expect(t.host.textContent).not.toContain('paused to take a new message');
  });
  it('still says a turn the person stopped was stopped', async () => {
    const records = [turn('in', [delivery('incoming')]), { ...turn('stopped', [ordinary('Half an answer')]), outcome: { kind: 'cancelled' as const, reason: 'cancelled' as const } }];
    const t = await mount(800, records);
    await until('the stopped turn says so', () => !!t.host.querySelector('[data-slot="turn-outcome"]'));
  });

  it('never pins an activity header, closed or opened, nor paints anything over its messages', async () => {
    // Owner 2026-11-21: an opened exchange pinned its header under the question and cut the next bubble in half.
    const t = await mount(800, [turn('own', [ordinary('Owner question', 'user'),
      ...Array.from({ length: 12 }, (_, i) => delivery(`a${i}`, `Update ${i}. `.repeat(45)))]),
      turn('conclusion', [ordinary('Following conclusion')])]);
    const lane = () => t.head()?.closest<HTMLElement>('[data-index]');
    const unpinned = () => !lane() || getComputedStyle(lane()!.firstElementChild!).position !== 'sticky';
    for (const open of [false, true]) {
      if (open) { t.button().click(); await untilStable('opened activity settled', () => t.scroll().scrollHeight); }
      for (const scrollTop of [80, 300, 850]) {
        t.scroll().scrollTop = scrollTop;
        await untilStable('scrolled', () => [t.scroll().scrollTop, t.head()?.getBoundingClientRect().top]);
        expect(unpinned(), `activity header pinned (open: ${open}, scrollTop: ${scrollTop})`).toBe(true);
      }
    }
    // Every opened message on screen shows its own first line: nothing else is painted over it.
    const cards = [...t.host.querySelectorAll<HTMLElement>('[data-user-card^="a"]')].filter(card => card.getBoundingClientRect().top >= t.scroll().getBoundingClientRect().top);
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      if (r.top + 4 < t.scroll().getBoundingClientRect().bottom) expect(card.contains(document.elementFromPoint(r.left + 20, r.top + 4)), card.dataset.userCard).toBe(true);
    }
  });

  it.each([390, 1280])('defaults closed with centered 44px semantic action and original bubbles on manual open (%i)', async width => {
    const t = await mount(width);
    expect(t.head()!.textContent).toContain('Received 1 · Sent 0');
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    // Includes title, aria-label, previews and copy controls in the closed subtree.
    expect(t.host.innerHTML).not.toContain('Agent update');
    expect(t.head()!.querySelector('[data-slot=message-copy]')).toBeNull();
    expect(t.host.querySelector('[data-agent-conversation-message="incoming"]')).toBeNull();
    const row = t.head()!.getBoundingClientRect();
    expect(row.height).toBe(44);
    const inline = t.head()!.querySelector("[data-activity-preview]")!.parentElement!.getBoundingClientRect();
    expect(Math.abs((inline.left + inline.right) / 2 - (row.left + row.right) / 2)).toBeLessThan(1);
    t.button().click();
    await until('original agent input visible', () => !!t.host.querySelector('[data-agent-conversation-message="incoming"]'));
    await untilStable('expanded height settled', () => t.scroll().scrollHeight);
    expect(t.button().getAttribute('aria-expanded')).toBe('true');
    expect(t.host.querySelector('[data-user-card="incoming"]')?.textContent).toContain('Agent update');
    t.button().click();
    await until('original bubble removed after shrink', () => !t.host.querySelector('[data-agent-conversation-message="incoming"]'));
    expect(t.host.innerHTML).not.toContain('Agent update');
    expect(t.host.querySelector('[data-agent-conversation-message="Panel answer"]')).not.toBeNull();
  });
  it('groups by source room and opens the selected original without expanding', async () => {
    const room = '33333333-3333-4333-8333-333333333333';
    const topic = '44444444-4444-4444-8444-444444444444';
    const source = (id: string, chat: string, body: string) => {
      const item = delivery(id, body);
      item.text = item.text.replace('chat_kind="group"', `chat_kind="${chat === topic ? 'topic' : 'group'}" source_link="gugu-chat://${chat}/${id}"`);
      return item;
    };
    const first = source(me, room, 'First update');
    const second = source(peer.slice(5), room, 'Second update');
    second.text = second.text.replace(peer, 'user:' + topic);
    const third = source(room, topic, `Try [Topic update](gugu-chat://${topic})`);
    const t = await mount(390, [turn('in', [first, second, third])], true);
    const row = t.head()!;
    expect(row.textContent).toBe('Received 3 · Sent 0 · 2 spaces');
    row.querySelector<HTMLElement>('[data-activity-preview]')!.click();
    expect(row.querySelectorAll('[data-activity-target]')).toHaveLength(2);
    expect(row.textContent).toContain('Try Topic update');
    expect(row.textContent).not.toContain('gugu-chat://');
    row.querySelector<HTMLElement>(`[data-activity-target="${room}"]`)!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    const messages = row.querySelectorAll<HTMLElement>('[data-activity-message]');
    expect(messages).toHaveLength(2);
    expect(messages[0].textContent).toContain('First update');
    messages[1].click();
    expect(t.open).toHaveBeenCalledWith({ kind: 'chat', chatId: room, messageId: peer.slice(5) });
    expect(row.textContent).not.toContain('update');
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
  });
  it('previews on hover and dismisses on Escape without expanding', async () => {
    const t = await mount(800, undefined, true);
    const trigger = t.head()!.querySelector<HTMLElement>('[data-activity-preview]')!;
    await userEvent.hover(trigger);
    await until('preview shows the latest message', () => !!t.head()?.querySelector(':popover-open')?.textContent?.includes('Agent update'));
    await userEvent.keyboard('{Escape}');
    await until('preview contents removed', () => !t.head()?.textContent?.includes('Agent update'));
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    expect(t.open).not.toHaveBeenCalled();
  });
  it('opens only space summaries from the chevron, then jumps without expanding the transcript', async () => {
    const t = await mount(800, undefined, true);
    const row = t.head()!;
    const arrow = row.querySelector('svg:last-child')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    await userEvent.click(row, { position: { x: arrow.left + arrow.width / 2 - box.left, y: box.height / 2 } });
    expect(row.querySelector('[data-collapse-id]')).toBeNull();
    expect(row.querySelector(':popover-open [data-activity-target]')?.textContent).toContain('Agent update');
    expect(row.querySelector('[data-activity-message]')).toBeNull();
    expect(t.host.querySelector('[data-user-card="incoming"]')).toBeNull();
    row.querySelector<HTMLElement>('[data-activity-target]')!.click();
    row.querySelector<HTMLElement>('[data-activity-message]')!.click();
    expect(t.open).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: 'group' });
    expect(t.head()!.dataset.expanded).toBe('false');
  });
  it('navigates an agent name independently of expanding the record', async () => {
    const direct = delivery('direct');
    direct.text = direct.text.replace('chat_kind="group"', 'chat_kind="dm"');
    const t = await mount(800, [turn('in', [direct])], true);
    t.head()!.querySelector<HTMLButtonElement>('[data-activity-preview]')!.click();
    t.head()!.querySelector<HTMLButtonElement>('[data-activity-target]')!.click();
    t.head()!.querySelector<HTMLButtonElement>('[data-activity-message]')!.click();
    expect(t.open).toHaveBeenCalledWith({ kind: 'sender', userId: peer.slice(5) });
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
  });
  it('opens the owning activity and positions the original message for a search-result jump', async () => {
    const records = Array.from({ length: 18 }, (_, i) => turn(`search${i}`, [delivery(`search${i}`, `Search result ${i}. `.repeat(50))]));
    const t = await mount(390, [...records, turn('answer', [ordinary('Search ending')])]);
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    t.view.scrollToItem('search12', { align: 'center' });
    await until('search opens the owning activity', () => t.head()?.dataset.expanded === 'true');
    await untilStable('original search result positioned', () => {
      const row = t.host.querySelector('[data-agent-conversation-message="search12"]');
      return row?.getBoundingClientRect().top;
    });
    const row = t.host.querySelector('[data-agent-conversation-message="search12"]')!.getBoundingClientRect();
    const viewport = t.scroll().getBoundingClientRect();
    expect(row.top).toBeGreaterThanOrEqual(viewport.top);
    expect(row.top).toBeLessThan(viewport.bottom);
  });
  it.each(['answered', 'withdrawn'] as const)('preserves an opened activity when a question is %s in the active and committed transcript', async state => {
    const records = [turn('own', [ordinary('Owner question', 'user')]), turn('report', [delivery('incoming')])];
    const t = await mount(800, records);
    t.button().click();
    await until('report opened', () => t.head()?.dataset.expanded === 'true');
    const receipt = turn('receipt', [{ ...ordinary('receipt', 'user'), text: '<gugu_question_answer>\n'
      + JSON.stringify({ question_id: 'question', state, answers: [{ selected: ['Keep it'] }] }) + '\n</gugu_question_answer>' }]);
    t.state.transcript.activeTurn.set(receipt, 'generating');
    await until('answer status row mounted', () => !!t.host.querySelector('[data-slot="question-answer"]'));
    expect(t.head()?.dataset.expanded).toBe('true');
    expect(t.host.querySelector('[data-user-card="incoming"]')).not.toBeNull();
    batch(() => { t.state.transcript.history.seed([...records, receipt]); t.state.transcript.activeTurn.set(null); });
    await untilStable('answer reconciled', () => t.scroll().scrollHeight);
    expect(t.head()?.dataset.expanded).toBe('true');
    expect(t.host.querySelector('[data-user-card="incoming"]')).not.toBeNull();
    expect(t.host.textContent).not.toContain('<gugu_question_answer>');
  });
  it('shows a declined install as one host receipt live and on replay without closing the open activity', async () => {
    const records = [turn('own', [ordinary('Owner question', 'user')]), turn('report', [delivery('incoming')])];
    const t = await mount(390, records);
    t.button().click();
    await until('report opened', () => t.head()?.dataset.expanded === 'true');
    const text = '<gugu_human_tool_result>\n' + JSON.stringify({
      tool: 'app_install', request_id: 'test-request', state: 'finished',
      result: { installed: false, outcome: 'declined', name: 'Calendar', next: 'Do not send the card again.' },
    }) + '\n</gugu_human_tool_result>\nThis is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.';
    const receipt = turn('receipt', [{ ...ordinary('receipt', 'user'), text }]);
    const check = () => {
      expect(t.host.textContent).not.toContain('gugu_human_tool_result');
      expect(t.host.textContent).not.toContain('test-request');
      expect(t.host.textContent).not.toContain('Do not send');
      expect(t.host.querySelectorAll('[data-slot="human-tool-result"]')).toHaveLength(1);
      expect(t.host.textContent).toContain('Declined installation of Calendar');
      expect(t.head()?.dataset.expanded).toBe('true');
    };
    t.state.transcript.activeTurn.set(receipt, 'generating');
    await untilStable('live receipt', () => t.scroll().scrollHeight);
    check();
    batch(() => { t.state.transcript.history.seed([...records, receipt]); t.state.transcript.activeTurn.set(null); });
    await untilStable('committed receipt', () => t.scroll().scrollHeight);
    check();
    expect((receipt.items[0] as ChatMessage).text).toBe(text);
  });
  it('preserves an opened activity when another report arrives', async () => {
    const records = [turn('own', [ordinary('Owner question', 'user')]), turn('report', [delivery('incoming')])];
    const t = await mount(800, records);
    t.button().click();
    await until('report opened', () => t.head()?.dataset.expanded === 'true');
    t.state.transcript.history.seed([...records, turn('second', [delivery('second')])]);
    await until('second report visible inside the activity', () => !!t.host.querySelector('[data-user-card="second"]'));
    expect(t.head()?.dataset.expanded).toBe('true');
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
  });
  it('preserves manual reading across remount and collapses old A2A while following a new owner input to bottom', async () => {
    const t = await mount(800, [turn('a', [delivery('incoming', 'Long agent content '.repeat(500))]), turn('p', [ordinary('Panel answer')])]);
    t.button().click();
    await until('body open', () => !!t.host.querySelector('[data-user-card="incoming"]'));
    t.remount();
    await until('expanded state restored', () => t.head()?.getAttribute('data-expanded') === 'true');
    const input = ordinary('Latest own message', 'user');
    t.state.transcript.history.seed([turn('a', [delivery('incoming')]), turn('p', [ordinary('Panel answer')]), turn('own', [input])]);
    await until('new input mounted', () => !!t.host.querySelector('[data-user-card="Latest own message"]'));
    await until('old body closed', () => !t.host.querySelector('[data-user-card="incoming"]'));
    await untilStable('tail follows shrink', () => [t.scroll().scrollTop, t.scroll().scrollHeight]);
    const card = t.host.querySelector('[data-user-card="Latest own message"]')!.getBoundingClientRect();
    const viewport = t.scroll().getBoundingClientRect();
    expect(card.bottom).toBeLessThanOrEqual(viewport.bottom + 1);
    expect(card.top).toBeGreaterThanOrEqual(viewport.top - 1);
  });
  it.each(['group', 'topic'])('folds consecutive human %s turns including steps and recaps, then stops at a DM', async kind => {
    const exchange = (id: string, text: string, index: number): TranscriptTurn => {
      const input = delivery(id, text, 'human');
      input.text = input.text.replaceAll('group', kind);
      const reply = { ...ordinary(`send-${id}:sent:receipt${index}`), text: 'Group answer ' + id, seq: 2,
        sentAddresses: { target: { kind: 'chat' as const, conversationId: kind, whisper: false },
          recipients: [`user:${me}`], confirmed: true, chatKind: kind as 'group' | 'topic', replyTo: null } };
      return { ...turn(id, []), seq: index, items: [input,
        { kind: 'execute-tool-call', id: id + '-step', seq: 1, toolCallId: id, title: 'Read', status: 'done', command: 'pwd' },
        reply, { ...ordinary('note-' + id), text: 'Recap ' + id, seq: 3 }] as TranscriptTurn['items'] };
    };
    const dm = delivery('dm', 'Private question', 'human');
    dm.text = dm.text.replace('chat_kind="group"', 'chat_kind="dm"');
    const t = await mount(800, [exchange('one', 'Why ski?', 1), exchange('two', 'Anything else?', 2),
      { ...turn('private', [dm, ordinary('Private answer')]), seq: 3 }], true);
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.head()!.textContent).toBe('Received 2 · Sent 2 · 1 space');
    expect(t.host.querySelector('[data-slot="turn-process"]')).toBeNull();
    for (const text of ['Why ski?', 'Anything else?', 'Group answer', 'Recap']) expect(t.host.innerHTML).not.toContain(text);
    expect(t.host.textContent).toContain('Private question');
    expect(t.host.textContent).toContain('Private answer');
    t.button().click();
    expect(t.head()!.querySelectorAll('[data-activity-target]')).toHaveLength(1);
    t.head()!.querySelector<HTMLElement>('[data-activity-target]')!.click();
    expect(t.head()!.querySelectorAll('[data-activity-message]')).toHaveLength(4);
    expect(t.host.querySelector('[data-user-card="one"]')).toBeNull();
    expect(t.host.textContent).not.toContain('Recap two');
    expect(t.head()!.dataset.expanded).toBe('false');
  });
  it.each([true, false])('reads a framed Codex reply only with a real receipt (success=%s)', async success => {
    const receipt = '6417511d-8f36-4cbc-8cbb-81ce9f97df73';
    const text = success ? `replied (id=msg:${receipt})` : 'delivery timed out';
    const call: ChatItem = { kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'Send',
      server: 'gugu', tool: 'message_send', status: 'done',
      rawInput: JSON.stringify({ chat_id: 'group', reply_to_message_id: 'msg:question', text: 'On the slopes' }),
      outputText: 'Wall time: 0.2262 seconds\nOutput:\n' + JSON.stringify([{ type: 'text', text }]) };
    const t = await mount(800, [{ ...turn('shared', []), items: [delivery('question', 'Why ski?', 'human'),
      call, ordinary('Closing note')] as TranscriptTurn['items'] }], true);
    expect(t.head()!.textContent).toBe(`Received 1 · Sent ${success ? 1 : 0} · 1 space`);
    expect(t.host.textContent?.includes('Closing note')).toBe(!success);
    if (success) {
      t.head()!.querySelector<HTMLElement>('[data-activity-preview]')!.click();
      t.head()!.querySelector<HTMLElement>('[data-activity-target]')!.click();
      const messages = t.head()!.querySelectorAll<HTMLElement>('[data-activity-message]');
      expect(messages).toHaveLength(2);
      messages[1].click();
      expect(t.open).toHaveBeenCalledWith({ kind: 'chat', chatId: 'group', messageId: receipt });
    }
  });
  it('keeps direct human deliveries and panel replies outside activity', async () => {
    const direct = delivery('human', 'Human DM', 'human');
    direct.text = direct.text.replace('chat_kind="group"', 'chat_kind="dm"');
    const t = await mount(800, [turn('t', [delivery('a'), direct, ordinary('Panel text'), delivery('b')])]);
    expect(t.host.querySelector('[data-agent-conversation-message="Panel text"]')).not.toBeNull();
    expect(t.host.querySelector('[data-user-card="human"]')?.textContent).toContain('Human DM');
    expect(t.host.querySelector('[data-user-card="a"]')).toBeNull();
    expect(t.host.querySelector('[data-user-card="b"]')).toBeNull();
  });
  it('updates the same semantic row from pending to received receipt, and stops its light flow when settled', async () => {
    const t = await mount(800, [turn('base', [delivery('incoming')])]);
    const head = t.head();
    const call = { kind: 'mcp-tool-call' as const, id: 'send', toolCallId: 'send', seq: 0, title: 'Send',
      server: 'gugu', tool: 'message_send', status: 'running' as const,
      rawInput: JSON.stringify({ chat_id: 'group', to_user_ids: [peer], text: 'Real reply content' }) };
    const running: TranscriptTurn = { id: 'running', seq: 1, initiator: 'user', items: [call] };
    t.state.transcript.activeTurn.set(running, 'generating');
    await until('live semantic state', () => t.head()?.getAttribute('data-live') === 'true');
    expect(t.head()).toBe(head);
    expect(t.head()!.textContent).toContain('Received 1 · Sent 0');
    expect(t.host.querySelector('[data-user-card="send:sent:6417511d-8f36-4cbc-8cbb-81ce9f97df73"]')).toBeNull();
    const finished: TranscriptTurn = { ...running, outcome: { kind: 'done' }, items: [{ ...call, status: 'done',
      outputText: 'sent (id=msg:6417511d-8f36-4cbc-8cbb-81ce9f97df73)' }] };
    batch(() => { t.state.transcript.history.seed([turn('base', [delivery('incoming')]), finished]); t.state.transcript.activeTurn.set(null); });
    await until('settled confirmed count', () => !!t.head()?.textContent?.includes('Received 1 · Sent 1'));
    expect(t.head()).toBe(head);
    expect(t.head()!.getAttribute('data-live')).toBe('false');
    expect(t.host.innerHTML).not.toContain('Real reply content');
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
  });
  it('folds a group reply to the viewer into the same activity row, with no text and an exact source link', async () => {
    const base: ChatMessage = { ...ordinary('reply:sent:receipt'), text: 'I answered your question.',
      sentAddresses: { target: { kind: 'chat', conversationId: 'group', whisper: false },
        recipients: [`user:${me}`], confirmed: true, chatKind: 'group', replyTo: null } };
    const question = ordinary('The owner asks in the panel.', 'user');
    const t = await mount(800, [turn('ask', [question]), turn('reply', [base])], true);
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.head()!.textContent).toContain('Received 0 · Sent 1');
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    expect(t.host.innerHTML).not.toContain('I answered your question.');
    expect(t.host.querySelector(`[data-user-card="${question.id}"]`)?.textContent).toContain(question.text);
    t.head()!.querySelector<HTMLButtonElement>('[data-activity-preview]')!.click();
    t.head()!.querySelector<HTMLElement>('[data-activity-target="group"]')!.click();
    t.head()!.querySelector<HTMLButtonElement>('[data-activity-message]')!.click();
    expect(t.open).toHaveBeenCalledWith({ kind: 'chat', chatId: 'group', messageId: 'receipt' });
    expect(t.host.textContent).not.toContain('I answered your question.');
    expect(t.state.transcript.state.committedTurns[1].items).toHaveLength(1);
  });
  it('keeps the running process in sight after a group reply to the viewer, and folds it once the turn ends', async () => {
    const reply: ChatMessage = { ...ordinary('reply:sent:receipt'), text: 'I answered your card.',
      sentAddresses: { target: { kind: 'chat', conversationId: 'group', whisper: false },
        recipients: [`user:${me}`], confirmed: true, chatKind: 'group', replyTo: null } };
    const card = ordinary('The owner hands over a card.', 'user');
    const t = await mount(800, [turn('in', [delivery('incoming')])]);
    const running: TranscriptTurn = { id: 'card', seq: 1, initiator: 'user',
      items: [card, ordinary('Listing the folder'), ordinary('Waiting for sleep'), reply] as TranscriptTurn['items'] };
    t.state.transcript.activeTurn.set(running, 'generating');
    // The send closed its segment: the process line and the agent's last words stay on screen, the send is the A2G row.
    await until('the running process is drawn', () => !!t.host.textContent?.includes('Waiting for sleep'));
    expect(t.host.textContent).toContain('Received 0 · Sent 1');
    expect(t.host.innerHTML).not.toContain('I answered your card.');
    batch(() => {
      t.state.transcript.history.seed([turn('in', [delivery('incoming')]), { ...running, outcome: { kind: 'done' } }]);
      t.state.transcript.activeTurn.set(null);
    });
    await until('the ended turn folds into its group reply', () => !t.host.textContent?.includes('Waiting for sleep'));
    expect(t.host.textContent).toContain('Received 0 · Sent 1');
    expect(t.host.innerHTML).not.toContain('I answered your card.');
  });
  it('keeps the running process of a turn an agent delivery started in sight, and folds it once the turn ends', async () => {
    const step = (id: string) => ({ kind: 'execute-tool-call' as const, id, seq: 0, toolCallId: id, title: id, command: id, status: 'done' as const });
    const running: TranscriptTurn = { id: 'task', seq: 1, initiator: 'user',
      items: [delivery('task-input', 'Review the draft'), step('cat draft.md'), step('wc -w draft.md')] as TranscriptTurn['items'] };
    const t = await mount(800, [turn('in', [delivery('incoming')])]);
    // A long task from another agent: minutes of steps and no text yet. The delivery folds; the run it started does not.
    t.state.transcript.activeTurn.set(running, 'generating');
    await until('the running process is drawn outside the fold',
      () => !!t.host.querySelector('[data-slot="turn-process"][data-live="true"], [data-conversation-process][data-live="true"]'));
    expect(t.host.querySelector('[data-user-card="task-input"]')).toBeNull();
    batch(() => {
      t.state.transcript.history.seed([turn('in', [delivery('incoming')]), { ...running, outcome: { kind: 'done' } }]);
      t.state.transcript.activeTurn.set(null);
    });
    await until('the ended turn folds into its delivery',
      () => !t.host.querySelector('[data-slot="turn-process"], [data-conversation-process]'));
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
  });
  it('keeps the run live while its last item is a group send, whoever the send names', async () => {
    const send = (id: string, recipients: string[]): ChatMessage => ({ ...ordinary(`send-${id}:sent:receipt`), text: `${id} text`,
      sentAddresses: { target: { kind: 'chat', conversationId: 'group', whisper: false },
        recipients, confirmed: true, chatKind: 'group', replyTo: null } });
    const liveLine = (t: Awaited<ReturnType<typeof mount>>) => !!t.host.querySelector('[data-slot="turn-process"][data-live="true"], [data-conversation-process][data-live="true"]');
    for (const [id, recipients] of [['to-viewer', [`user:${me}`]], ['progress', ['user:someone-else']]] as const) {
      const t = await mount(800, [turn('in', [delivery('incoming')])]);
      const running: TranscriptTurn = { id: `card-${id}`, seq: 1, initiator: 'user',
        items: [ordinary('The owner hands over a card.', 'user'), ordinary('Waiting for sleep'), send(id, [...recipients])] as TranscriptTurn['items'] };
      // The send is the last item and the next step has not arrived yet: the run is still the one on screen.
      t.state.transcript.activeTurn.set(running, 'generating');
      await until(`the running process is drawn after a ${id} send`, () => !!t.host.textContent?.includes('Waiting for sleep'));
      await until(`its process line is live after a ${id} send`, () => liveLine(t));
    }
  });
  it('keeps the run live while its group send is still in flight', async () => {
    const liveLine = (t: Awaited<ReturnType<typeof mount>>) => !!t.host.querySelector('[data-slot="turn-process"][data-live="true"], [data-conversation-process][data-live="true"]');
    for (const [id, toUserIds] of [['group', undefined], ['peer', [peer]]] as const) {
      const t = await mount(800, [turn('in', [delivery('incoming')])]);
      const firstReply: ChatMessage = { ...ordinary(`first-${id}:sent:receipt`), text: 'Got it.',
        sentAddresses: { target: { kind: 'chat', conversationId: 'group', whisper: false },
          recipients: [`user:${me}`], confirmed: true, chatKind: 'group', replyTo: null } };
      const sleep = { kind: 'execute-tool-call' as const, id: `sleep-${id}`, seq: 0, toolCallId: `sleep-${id}`, title: 'Waiting for sleep',
        command: 'sleep 6', status: 'done' as const };
      const call = { kind: 'mcp-tool-call' as const, id: `send-${id}`, toolCallId: `send-${id}`, seq: 0, title: 'Send',
        server: 'gugu', tool: 'message_send', status: 'running' as const,
        rawInput: JSON.stringify({ chat_id: 'group', ...(toUserIds ? { to_user_ids: toUserIds } : {}), text: 'Halfway there' }) };
      const running: TranscriptTurn = { id: `card-${id}`, seq: 1, initiator: 'user',
        items: [ordinary('The owner hands over a card.', 'user'), ordinary('Replying first'), firstReply, sleep, call] as TranscriptTurn['items'] };
      // Codex: the send call runs until the server confirms it, and the work before it is what the viewer watches.
      t.state.transcript.activeTurn.set(running, 'generating');
      await until(`its process line is live while a ${id} send is in flight`, () => liveLine(t));
    }
  });
  it('joins a group reply to the viewer with adjacent agent activity in one row', async () => {
    const base: ChatMessage = { ...ordinary('reply:sent:receipt'), text: 'I answered your question.',
      sentAddresses: { target: { kind: 'chat', conversationId: 'group', whisper: false },
        recipients: [`user:${me}`], confirmed: true, chatKind: 'group', replyTo: null } };
    const t = await mount(800, [turn('a', [delivery('incoming')]), turn('reply', [base])]);
    expect(t.host.querySelectorAll('[data-agent-activity]')).toHaveLength(1);
    expect(t.head()!.textContent).toContain('Received 1 · Sent 1');
    expect(t.host.innerHTML).not.toContain('I answered your question.');
  });
  it('keeps the owner question and a direct send to the owner visible', async () => {
    const target = { kind: 'chat' as const, conversationId: 'direct', whisper: false, recipientUserId: me };
    const sent: ChatMessage = { ...ordinary('owner-send:sent:receipt'), text: 'The owner still sees this answer.', sentTo: target,
      sentAddresses: { target, recipients: [`user:${me}`], confirmed: true, chatKind: 'dm', replyTo: null } };
    const question = ordinary('The owner still sees this question.', 'user');
    const t = await mount(800, [turn('activity', [delivery('incoming')]), turn('owner', [question, sent])]);
    expect(t.host.querySelector(`[data-user-card="${question.id}"]`)?.textContent).toContain(question.text);
    expect(t.host.querySelector(`[data-user-card="${sent.id}"]`)?.textContent).toContain(sent.text);
    expect(t.host.querySelector('[data-agent-activity]')?.textContent ?? '').not.toContain('Replied to you');
    expect(t.state.transcript.state.committedTurns[1].items).toEqual([question, sent]);
  });
  it('keeps an opened group and source identity when older adjacent messages are prepended', async () => {
    const t = await mount(800, [turn('a', [delivery('incoming')]), turn('p', [ordinary('Panel answer')])]);
    const id = t.head()!.dataset.agentActivity;
    t.button().click();
    await until('initial body expanded', () => !!t.host.querySelector('[data-user-card="incoming"]'));
    t.state.transcript.history.seed([turn('old', [delivery('older')]), turn('a', [delivery('incoming')]), turn('p', [ordinary('Panel answer')])]);
    await until('prepended activity visible in same opened region', () => !!t.host.querySelector('[data-user-card="older"]'));
    expect(t.head()!.dataset.agentActivity).toBe(id);
    expect(t.button().getAttribute('aria-expanded')).toBe('true');
  });
  it.each([390, 1280])('keeps the following message where it is when an on-screen exchange is collapsed (%i)', async width => {
    const t = await mount(width, [...Array.from({ length: 4 }, (_, i) => turn(`before${i}`, [ordinary(`Before ${i}. `.repeat(20))])),
      ...Array.from({ length: 3 }, (_, i) => turn(`a${i}`, [delivery(`a${i}`, `Update ${i}.`)])),
      turn('panel', [ordinary('Following conclusion')]), ...Array.from({ length: 15 }, (_, i) => turn(`tail${i}`, [ordinary(`Tail ${i}. `.repeat(20))]))]);
    const top = () => t.head()!.getBoundingClientRect().top - t.scroll().getBoundingClientRect().top;
    t.scroll().scrollTop += top() - 60;
    await untilStable('header placed near the top', () => top());
    t.button().click();
    await until('following conclusion mounted', () => !!t.host.querySelector('[data-user-card="Following conclusion"]'));
    await untilStable('open exchange settled', () => [t.scroll().scrollTop, t.scroll().scrollHeight]);
    const conclusion = () => t.host.querySelector('[data-user-card="Following conclusion"]')!.getBoundingClientRect().top;
    const before = conclusion();
    expect(before, 'the conclusion is on screen').toBeLessThan(t.scroll().getBoundingClientRect().bottom);
    t.button().click();
    await untilStable('collapse settled', () => [t.scroll().scrollTop, t.scroll().scrollHeight]);
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    expect(Math.abs(conclusion() - before), 'the reader keeps the conclusion where it was').toBeLessThan(2);
  });
  it.each([390, 1280])('keeps the clicked line where it is when the following message is off screen (%i)', async width => {
    // Owner 2026-11-12: opened an exchange in the text, closed it again, and the view went from the 11:51 message to
    // the 11:53 one. With the conclusion below the screen, the line the reader clicked is what stays put.
    const t = await mount(width, [...Array.from({ length: 6 }, (_, i) => turn(`before${i}`, [ordinary(`Before ${i}. `.repeat(20))])),
      ...Array.from({ length: 24 }, (_, i) => turn(`a${i}`, [delivery(`a${i}`, `Update ${i}. `.repeat(45))])),
      turn('panel', [ordinary('Following conclusion')]), ...Array.from({ length: 6 }, (_, i) => turn(`tail${i}`, [ordinary(`Tail ${i}. `.repeat(20))]))]);
    const top = () => t.head()!.getBoundingClientRect().top - t.scroll().getBoundingClientRect().top;
    t.scroll().scrollTop += top() - 200;
    await untilStable('header placed in the text', () => top());
    t.button().click();
    await untilStable('open exchange settled', () => [t.scroll().scrollTop, t.scroll().scrollHeight]);
    const clicked = top();
    expect(Math.abs(clicked - 200), 'opening keeps the header where it was').toBeLessThan(2);
    expect(t.host.querySelector('[data-user-card="Following conclusion"]'), 'the conclusion is below the screen').toBeNull();
    t.button().click();
    await until('following conclusion mounted', () => !!t.host.querySelector('[data-user-card="Following conclusion"]'));
    await untilStable('collapse settled', () => [t.scroll().scrollTop, t.scroll().scrollHeight]);
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    expect(Math.abs(top() - clicked), 'the clicked line stays where it was').toBeLessThan(2);
    const conclusion = t.host.querySelector('[data-user-card="Following conclusion"]')!.getBoundingClientRect();
    expect(conclusion.top, 'the conclusion follows it').toBeGreaterThan(t.head()!.getBoundingClientRect().bottom - 1);
    expect(conclusion.top).toBeLessThan(t.scroll().getBoundingClientRect().bottom);
  });
  it('returns offscreen rows to zero after collapse and a mid-animation history prepend', async () => {
    const records = Array.from({ length: 30 }, (_, i) => turn(`history${i}`, [delivery(`history${i}`, `Long update ${i}. `.repeat(90))]));
    const ending = turn('ending', [ordinary('Visible conclusion')]);
    const t = await mount(800, [...records, ending]);
    const closedHeight = t.scroll().scrollHeight;
    t.button().click();
    await untilStable('all open row heights settled', () => t.scroll().scrollHeight);
    // The reader collapses from the header on screen; nearly all of the opened rows are offscreen below it.
    t.scroll().scrollTop += t.head()!.getBoundingClientRect().top - t.scroll().getBoundingClientRect().top - 40;
    await untilStable('open scrolled position', () => t.scroll().scrollTop);
    t.button().click();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    t.state.transcript.history.seed([turn('earlier', [delivery('earlier')]), ...records, ending]);
    await until('group closed', () => t.button().getAttribute('aria-expanded') === 'false');
    await untilStable('offscreen shrink settled', () => t.scroll().scrollHeight);
    expect(t.scroll().scrollHeight).toBe(closedHeight);
    expect(t.host.querySelector('[data-user-card="Visible conclusion"]')).not.toBeNull();
    t.remount();
    await untilStable('remount preserved collapsed geometry', () => t.scroll().scrollHeight);
    expect(t.scroll().scrollHeight).toBe(closedHeight);
  });
  it('removes the opened content at once on manual collapse when reduced motion is enabled', async () => {
    await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const t = await mount(800, [turn('own', [ordinary('Owner question', 'user'), ...Array.from({ length: 24 }, (_, i) => delivery(`a${i}`, `Update ${i}. `.repeat(45))) ]),
      turn('conclusion', [ordinary('Following conclusion. '.repeat(60))]), ...Array.from({ length: 10 }, (_, i) => turn(`tail${i}`, [ordinary(`Tail ${i}. `.repeat(20))]))]);
    t.button().click();
    await untilStable('reduced motion open geometry', () => t.scroll().scrollHeight);
    const top = () => t.head()!.getBoundingClientRect().top;
    const clicked = top();
    t.button().click();
    await until('reduced motion content immediately removed', () => !t.host.querySelector('[data-user-card="a0"]'));
    await untilStable('reduced motion final anchor', () => t.scroll().scrollTop);
    expect(t.button().getAttribute('aria-expanded')).toBe('false');
    expect(Math.abs(top() - clicked), 'the clicked header stays where it was').toBeLessThan(2);
  });
  it('keeps closed activity lanes at header height while idle prefetch measures the surrounding history', async () => {
    const records = Array.from({ length: 18 }, (_, i) => turn(`t${i}`, [delivery(`hidden${i}`, 'A hidden long agent update. '.repeat(100)), ordinary(`Panel reply ${i}`)]));
    const t = await mount(800, records);
    const oversized: number[] = [];
    for (let i = 0; i < 30; i++) {
      t.scroll().scrollTop = i * 80;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      for (const header of t.host.querySelectorAll<HTMLElement>('[data-agent-activity][data-expanded="false"]')) {
        const height = Number.parseFloat(header.closest<HTMLElement>('[data-index]')!.style.height);
        if (height > 70) oversized.push(height);
      }
    }
    expect(oversized, 'prefetch must not restore reserved height for an invisible folded message').toEqual([]);
  });
});
