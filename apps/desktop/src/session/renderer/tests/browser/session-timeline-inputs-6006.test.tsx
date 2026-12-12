import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext, createChatState, createChatView, pinTopMode } from '@gugu/session-chat-ui';
import type { ChatContext, ChatState, ChatView, TranscriptTurn } from '@gugu/session-chat-ui';
import { SessionTimeline } from '@renderer/features/sessions/view/session-timeline';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@renderer/index.css';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import type { DisplayIdentity } from '@/lib/displayIdentity';
import { unread } from '../../../../../../../tests/support/testHarness';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads;
// this test loaded app-state only through them, so load it here as before.
import '@renderer/lib/stores/app-state';

const harness = vi.hoisted(() => ({
  store: undefined as { chatState: ChatState; messageCount: number; scrollToItem: (id: string) => void } | undefined,
  context: undefined as ChatContext | undefined,
}));
vi.mock('@renderer/features/sessions/acp/acp-chat-resource-manager', () => ({
  findAcpChatStore: () => harness.store,
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: { get: () => undefined },
}));
vi.mock('@renderer/lib/chat/shared-chat-context', () => ({
  getSharedChatContext: () => harness.context,
}));

const message = (id: string, role: 'user' | 'assistant', text: string) =>
  ({ kind: 'message', id, seq: 0, role, text }) as TranscriptTurn['items'][number];
const delivery = (route: 'session-direct' | 'chat' | 'scheduled', body: string, chatKind = 'group', fromType = 'human') =>
  `<gugu_delivery route="${route}" from="Coordinator" from_id="user:coordinator" from_type="${fromType}" chat="Work" chat_kind="${chatKind}"><![CDATA[${body}]]></gugu_delivery>`;
const turn = (id: string, items: TranscriptTurn['items']): TranscriptTurn => ({
  id, seq: id === 'parent' ? 1 : 2, initiator: 'user', items,
});
const parent = turn('parent', [
  message('assignment', 'user', 'original assignment'),
  message('ack', 'assistant', 'ready'),
]);
const liveItems = () => [
  message('manual', 'user', 'start work'),
  message('initial-reply', 'assistant', 'working'),
  message('group-input', 'user', delivery('chat', 'group follow-up')),
  message('group-reply', 'assistant', 'group answer'),
  message('topic-input', 'user', delivery('chat', 'topic follow-up', 'topic')),
  message('topic-reply', 'assistant', 'topic answer'),
];
let root: Root;
let host: HTMLDivElement;
let state: ChatState;
let view: ChatView;
let context: ChatContext;
const ensureIdentity = vi.fn();

beforeEach(() => {
  installIdentityDirectoryBridge();
  publishIdentityDirectory(null, ensureIdentity);
  ensureIdentity.mockClear();
  context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72 });
  state = createChatState(context);
  state.transcript.history.seed([parent]);
  harness.context = context;
  harness.store = {
    chatState: state,
    // Kept constant deliberately: text and active-turn changes must be observed
    // from Solid, without an unrelated MobX count/status render to rescue them.
    messageCount: 2,
    scrollToItem: (id) => {
      view.setScrollMode(pinTopMode(id));
      state.scroll.set(pinTopMode(id));
    },
  };
  host = document.createElement('div');
  host.className = 'gugu-skin emlight';
  host.style.cssText = 'position:relative;width:900px;height:560px';
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <SessionLocalizationProvider>
      <SessionTimeline sessionId="session" />
      <div style={{ height: 560, marginLeft: 40 }} ref={(element) => {
        if (!element) return;
        view = createChatView({ context, state, parent: element });
        return () => view.dispose();
      }} />
    </SessionLocalizationProvider>,
  );
});
afterEach(() => {
  root.unmount();
  state.dispose();
  context.dispose();
  host.remove();
  harness.store = undefined;
  harness.context = undefined;
  publishIdentityDirectory(null, null);
  publishChatSummaries([]);
});
const ticks = () => [...host.querySelectorAll<HTMLButtonElement>('[data-tick-index]')];
const tickFor = (text: string) => ticks().find((tick) => tick.getAttribute('aria-label')?.includes(text))!;

async function expectJump(prompt: string, itemId: string) {
  await until(`tick for "${prompt}" renders`, () => Boolean(tickFor(prompt)));
  tickFor(prompt).click();
  await until(`"${itemId}" scrolled into view`, () => {
    const row = host.querySelector<HTMLElement>(`[data-item-id="${itemId}"]`);
    const scroller = host.querySelector<HTMLElement>('[data-chat-scroll]');
    if (!row || !scroller) return false;
    const bounds = row.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    return bounds.top >= viewport.top - 1 && bounds.top < viewport.bottom;
  });
}

describe('#6006 live minimap inputs', () => {
  it('adds each live group/topic input and updates its preview without changing the item count', async () => {
    // One input draws no rail; it starts at the second.
    await until('no rail for one input', () => ticks().length === 0);
    state.transcript.activeTurn.set(turn('live', liveItems()));
    await until('4 minimap ticks', () => ticks().length === 4);
    expect(tickFor('original assignment').dataset.tickSender).toBeUndefined();
    expect(tickFor('group follow-up').dataset.tickSender).toBe('group');
    expect(tickFor('topic follow-up').dataset.tickSender).toBe('chat');
    await page.elementLocator(tickFor('topic follow-up')).hover();
    await until('preview shows the topic answer', () => document.querySelector('[data-slot="preview-card-content"]')?.textContent?.includes('topic answer') === true);
    const changed = liveItems();
    changed[changed.length - 1] = message('topic-reply', 'assistant', 'updated topic answer');
    state.transcript.activeTurn.set(turn('live', changed));
    await until('preview shows the updated answer', () => document.querySelector('[data-slot="preview-card-content"]')?.textContent?.includes('updated topic answer') === true);
    expect(ticks()).toHaveLength(4);
    await expectJump('group follow-up', 'group-input');
    await expectJump('topic follow-up', 'topic-input');
  });

  it('keeps delayed App receipts out of jump labels and hover previews live and after replay', async () => {
    const receipt = '<gugu_human_tool_result>\n' + JSON.stringify({
      tool: 'app_install', request_id: 'test-request', state: 'finished',
      result: { installed: false, outcome: 'declined', name: 'Calendar' },
    }) + '\n</gugu_human_tool_result>\nThis is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.';
    const items = [
      message('manual', 'user', 'start work'), message('receipt', 'user', receipt),
      message('after', 'assistant', 'receipt follow-up'), message('next', 'user', 'next question'),
    ];
    const check = async (last: string, count: number) => {
      await until('both real inputs have mounted', () => !!tickFor(last) && !!tickFor('start work'));
      expect(ticks().map(tick => tick.getAttribute('aria-label')).join(' ')).not.toContain('gugu_human_tool_result');
      expect(ticks()).toHaveLength(count);
      await page.elementLocator(tickFor('start work')).hover();
      const preview = () => document.querySelector('[data-slot="preview-card-content"]')?.textContent;
      await until('human preview visible', () => !!preview()?.includes('start work'));
      expect(preview()).not.toContain('receipt follow-up');
      expect(preview()).not.toContain('gugu_human_tool_result');
    };
    state.transcript.activeTurn.set(turn('live', items));
    await check('next question', 3);
    state.transcript.activeTurn.set(null);
    state.transcript.history.seed([parent, { ...turn('live', [...items, message('last', 'user', 'replayed')]), outcome: { kind: 'done' } }]);
    await check('replayed', 4);
    await expectJump('next question', 'next');
  });

  it('keeps completed/replayed mid-turn inputs outside process folds and navigable', async () => {
    state.transcript.history.seed([parent, { ...turn('live', liveItems()), outcome: { kind: 'done' } }]);
    await until('4 minimap ticks', () => ticks().length === 4);
    await expectJump('group follow-up', 'group-input');
    await expectJump('topic follow-up', 'topic-input');
    expect(state.scroll.get()).toMatchObject({ kind: 'anchor', itemId: 'topic-input' });
    state.transcript.history.seed([parent]);
    await until('no rail for one input', () => ticks().length === 0);
  });

  it('keeps only humans in a busy live turn, with no hidden input reply or silence token in previews', async () => {
    state.transcript.activeTurn.set(turn('live', [
      message('human', 'user', 'Human before agent flood'),
      message('peer', 'user', delivery('session-direct', 'Agent session message')),
      message('peer-answer', 'assistant', 'Agent-only answer'),
      message('agent-group', 'user', delivery('chat', 'Agent group message', 'group', 'agent')),
      message('timer', 'user', delivery('scheduled', 'Scheduled work')),
      message('person', 'user', delivery('chat', 'Human group follow-up')),
      message('silence', 'assistant', '[NO_REPLY]'),
    ]));
    await until('only 3 human minimap ticks', () => ticks().length === 3);
    expect(ticks().map((tick) => tick.getAttribute('aria-label')).join('\n')).not.toMatch(/Agent session|Agent group|Scheduled work|NO_REPLY/);
    await page.elementLocator(tickFor('Human before agent flood')).hover();
    await until('human preview opens', () => !!document.querySelector('[data-slot="preview-card-content"]'));
    expect(document.querySelector('[data-slot="preview-card-content"]')?.textContent).not.toContain('Agent-only answer');
    await page.elementLocator(tickFor('Human group follow-up')).hover();
    await until('human sender preview opens', () => document.querySelector('[data-slot="preview-card-content"]')?.textContent?.includes('Human group follow-up') === true);
    expect(document.querySelector('[data-slot="preview-sender"]')?.textContent).toContain('Coordinator');
    expect(document.querySelector('[data-slot="preview-card-content"]')?.textContent).not.toContain('[NO_REPLY]');
    await expectJump('Human group follow-up', 'person');
    state.transcript.history.seed([parent, { ...turn('live', state.transcript.state.activeTurnSnapshot!.items), outcome: { kind: 'done' } }]);
    state.transcript.activeTurn.set(null);
    await until('replayed human minimap ticks', () => ticks().length === 3);
  });

  it('removes folded A2G narration from an open minimap preview when group identity arrives', async () => {
    publishChatSummaries([]);
    const send = { kind: 'mcp-tool-call' as const, id: 'send', toolCallId: 'send', seq: 2, title: 'Send', tool: 'message_send', server: 'gugu', status: 'done' as const,
      rawInput: JSON.stringify({ chat_id: 'group', text: 'private outgoing body' }), outputText: 'sent (id=msg:6417511d-8f36-4cbc-8cbb-81ce9f97df73)' };
    state.transcript.history.seed([parent, turn('owner-send', [message('owner', 'user', 'Owner question'), message('narration', 'assistant', 'private narration body'), send])]);
    await until('owner tick before group identity arrives', () => !!tickFor('Owner question'));
    await page.elementLocator(tickFor('Owner question')).hover();
    await until('unknown destination preserves the current preview', () => document.querySelector('[data-slot="preview-card-content"]')?.textContent?.includes('private narration body') === true);
    publishChatSummaries([{ id: 'group', kind: 'group', name: 'Test group', ...unread(0) }]);
    await until('group identity removes folded narration without another transcript update', () => {
      const preview = document.querySelector('[data-slot="preview-card-content"]');
      return preview?.textContent?.includes('Owner question') === true && !preview.textContent.includes('private narration body');
    });
    expect(document.querySelector('[data-slot="preview-card-content"]')!.innerHTML).not.toContain('private outgoing body');
  });

  it('reprojects historical sender identity when the directory arrives without a transcript change', async () => {
    const legacy = delivery('chat', 'Historical human').replace(' from_type="human"', '');
    state.transcript.activeTurn.set(turn('live', [message('legacy', 'user', legacy)]));
    await until('historical sender is requested', () => ensureIdentity.mock.calls.some(([ids]) => ids.includes('coordinator')));
    expect(ticks()).toHaveLength(0);
    const identity: DisplayIdentity = {
      id: 'coordinator', type: 'human', display_name: 'Coordinator', avatar: null, gugu_number: null,
      bio: null, owner_user_id: null, agent_public: null, desired_status: null, device_id: null,
      category: null, is_official: null, local_path: null, created_at: null, updated_at: null,
    };
    publishIdentityDirectory({ coordinator: identity }, ensureIdentity);
    await until('historical human tick appears', () => ticks().length === 2);
    expect(tickFor('Historical human').dataset.tickSender).toBe('group');
    publishIdentityDirectory({ coordinator: { ...identity, type: 'agent' } }, ensureIdentity);
    await until('historical agent tick disappears', () => ticks().length === 0);
    expect(tickFor('Historical human')).toBeUndefined();
  });
});
