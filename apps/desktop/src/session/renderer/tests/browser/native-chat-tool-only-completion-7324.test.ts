import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import { turnCompletionUnitDef } from '@session-chat/components/rows/turn-process/turn-completion.def';
import { createChatCaches } from '@session-chat/core/caches';
import { defaultChatTranslator } from '@session-chat/localization';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { nativeChatAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import { CHAT_COMPOSER_EDGE_FADE_PX } from '@session-chat/layout-geometry';
import { sessionComposerTrayClassName } from '@renderer/features/sessions/session-composer-styles';
import { SEGMENTERS } from '@session-chat/components/engine/unit-registry';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/session/renderer/features/apps/app-conversation.css';
import '@/mobile/phone-look.css';

const TURN: TranscriptTurn = {
  id: 'tool-only', seq: 1, initiator: 'user', startedAt: 10_000,
  items: [
    { kind: 'message', id: 'prompt', seq: 0, role: 'user', text: 'Reply in the original chat' },
    { kind: 'mcp-tool-call', id: 'send', seq: 1, toolCallId: 'send-call', title: 'message_send',
      status: 'done', server: 'gugu', tool: 'message_send', outputText: 'replied (id=msg:sent)' },
  ],
};
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); });

function mount(composer: 'slot' | 'none' = 'none', agentConversation = false) {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 72, agentConversation }, translator: defaultChatTranslator });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = nativeChatAppearance;
  host.classList.add('gugu-skin');
  host.style.cssText = 'position:fixed;top:0;left:0;width:640px;height:500px';
  document.body.append(host);
  const writeClipboardText = vi.fn(async (_text: string) => {});
  const view = createChatView({ context, state, parent: host, composer, commands: { writeClipboardText } });
  dispose = () => { view.dispose(); context.dispose(); state.dispose(); host.remove(); };
  const toolRow = () => host.querySelector<HTMLElement>('[data-item-id="send"] [data-slot="tool-call"]');
  return { state, context, host, toolRow, view, writeClipboardText };
}

it.each([
  { phone: false, band: false },
  { phone: false, band: true },
  { phone: true, band: false },
])('each box at the top of the composer stack draws its own lower fade (%o)', async ({ phone, band }) => {
  await page.viewport(1200, 700);
  const { state, host, view } = mount('slot', true);
  if (phone) { host.dataset.phoneShell = ''; host.dataset.taScope = ''; }
  state.transcript.history.seed([{ ...TURN, endedAt: 17_000, outcome: { kind: 'done' } }]);
  await until('bottom composer slot mounts', () => view.composerSlot?.parentElement?.dataset.chatComposerPlacement === 'bottom');
  const inner = view.composerSlot!;
  const layer = inner.parentElement!;
  // The schedule tray's shape: narrower than the card and above it, the card lifted 10px into it.
  const tray = document.createElement('div');
  tray.dataset.composerBand = '';
  tray.className = sessionComposerTrayClassName;
  tray.style.height = '34px';
  const card = document.createElement('div');
  card.dataset.slot = 'composer';
  card.style.cssText = band ? 'height:120px;margin-top:-10px' : 'height:120px';
  inner.append(...(band ? [tray, card] : [card]));
  await until('composer occupies its slot', () => inner.getBoundingClientRect().height >= 120);
  if (phone) {
    // The phone backs the input itself (its composer bar), not the rows above it.
    const inputs = card.appendChild(document.createElement('div'));
    inputs.dataset.slot = 'composer-inputs';
    inputs.style.display = 'contents';
    const bar = inputs.appendChild(document.createElement('div'));
    bar.dataset.slot = 'composer-bar';
    bar.style.cssText = 'position:relative;height:56px';
    expect(getComputedStyle(inner, '::before').content).toBe('none');
    const glass = getComputedStyle(bar, '::before');
    expect(glass.content).toBe('""');
    expect(Number.parseFloat(glass.width)).toBe(innerWidth);
    // The fade belongs to the card too: the transparent menu row above it must not end the fade at its own top.
    expect(getComputedStyle(layer, '::before').content).toBe('none');
    const fade = getComputedStyle(bar, '::after');
    expect(fade.backgroundImage).toContain('linear-gradient');
    expect(Number.parseFloat(fade.width)).toBe(innerWidth);
    expect(Number.parseFloat(fade.height)).toBe(CHAT_COMPOSER_EDGE_FADE_PX);
    expect(Number.parseFloat(fade.bottom)).toBe(bar.offsetHeight);
    return;
  }
  expect(getComputedStyle(layer, '::before').content).toBe('none');
  const box = inner.getBoundingClientRect();
  const radius = Number.parseFloat(getComputedStyle(inner).getPropertyValue('--radius-thread'));
  // The card's fade: column-wide (the card's width), ending at the card's top corners. Without a band this is the
  // column's top edge, as before.
  const fade = getComputedStyle(inner, '::before');
  const cardTop = card.getBoundingClientRect().top;
  expect(fade.content).not.toBe('none');
  expect(Number.parseFloat(fade.width)).toBe(box.width);
  expect(Number.parseFloat(fade.height)).toBe(CHAT_COMPOSER_EDGE_FADE_PX + radius);
  expect(box.top + Number.parseFloat(fade.top)).toBe(cardTop - CHAT_COMPOSER_EDGE_FADE_PX);
  expect(box.bottom - Number.parseFloat(fade.bottom)).toBe(cardTop + radius);
  if (!band) return;
  // The band's own fade: right above it, never wider than the band. Nothing spans the gap beside the band.
  const trayBox = tray.getBoundingClientRect();
  const own = getComputedStyle(tray, '::before');
  expect(own.content).not.toBe('none');
  // ...and only over the straight part of its top edge: inset by its own top corner radius on both sides.
  const corner = Number.parseFloat(getComputedStyle(tray).borderTopLeftRadius);
  expect(corner).toBeGreaterThan(0);
  expect(Number.parseFloat(getComputedStyle(tray).borderTopRightRadius)).toBe(corner);
  expect(Number.parseFloat(own.left)).toBe(corner);
  expect(Number.parseFloat(own.right)).toBe(corner);
  expect(Number.parseFloat(own.width)).toBe(trayBox.width - 2 * corner);
  expect(Number.parseFloat(own.height)).toBe(CHAT_COMPOSER_EDGE_FADE_PX);
  expect(trayBox.bottom - Number.parseFloat(own.bottom)).toBe(trayBox.top);
});

/** Park the pointer on a spot below the transcript, so no row is hovered. */
async function hoverAway(host: HTMLElement) {
  const away = document.createElement('div');
  away.dataset.testid = 'copy-hover-away';
  away.style.cssText = `position:fixed;left:0;top:${host.getBoundingClientRect().bottom + 10}px;width:10px;height:10px`;
  document.body.append(away);
  await page.getByTestId('copy-hover-away').hover();
  away.remove();
}

it('shows end actions only after done; preserves tool inspection and measured row height', async () => {
  const { state, context, host, toolRow, writeClipboardText } = mount();
  state.transcript.activeTurn.set(TURN);
  await until('the active tool row is visible', () => toolRow() != null);
  expect(host.querySelector('[data-slot="turn-completion"]')).toBeNull();

  state.transcript.activeTurn.commit();
  expect(state.transcript.state.turnStatus, 'tool-only turn stops running on commit').toBe('done');
  await until('end action strip', () => host.querySelector('[data-slot="turn-completion"]') != null);
  const tool = toolRow()!.querySelector<HTMLElement>('[data-collapse-id="send"]')!;
  tool.click();
  await until('tool output is inspectable', () => toolRow()?.textContent?.includes('replied (id=msg:sent)') === true);
  expect(host.querySelectorAll('[data-slot="turn-completion"]')).toHaveLength(1);
  const caches = createChatCaches();
  const completion = host.querySelector<HTMLElement>('[data-slot="turn-completion"]')!;
  const button = completion.querySelector('button')!;
  // #1041: same as the reply's footer copy — hidden until the row is hovered, and it only says "Copy".
  expect(button.textContent).toBe('Copy');
  expect(button.getAttribute('aria-label')).toBe('Copy');
  await hoverAway(host);
  await untilStable('unhovered copy settles', () => getComputedStyle(button).opacity);
  expect(getComputedStyle(button).opacity, 'the copy button shows without hover').toBe('0');
  await userEvent.hover(completion);
  await until('hovered copy shows', () => getComputedStyle(button).opacity === '1');
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('WebView clipboard denied'));
  button.click();
  expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('message_send\nreplied (id=msg:sent)');
  expect(writeText).not.toHaveBeenCalled();
  const measured = turnCompletionUnitDef.measure(
    { kind: 'turn-completion', id: 'tool-only:completion', turnId: TURN.id, text: 'message_send' },
    { theme: context.theme, width: 640, isCollapsed: () => false, expanded: () => false, caches, expandedId: null },
    turnCompletionUnitDef.vars!,
  );
  expect(completion.offsetHeight).toBe(measured);
  caches.clearAll();
});

it('in the conversation layout it is the reply bubble\'s own copy action, revealed only by hovering its row (#1041)', async () => {
  const { state, context, host, writeClipboardText } = mount('none', true);
  state.transcript.history.seed([
    { ...TURN, id: 'replied', seq: 0, endedAt: 9_000, outcome: { kind: 'done' },
      items: [{ ...TURN.items[0], id: 'prompt-0' }, { kind: 'message', id: 'answer', seq: 1, role: 'assistant', text: 'Answer.' }] },
    { ...TURN, endedAt: 17_000, outcome: { kind: 'done', reason: 'end_turn' } },
  ]);
  await until('end actions mounted', () => host.querySelector('[data-slot="turn-completion"] button') != null);
  const completion = host.querySelector<HTMLElement>('[data-slot="turn-completion"]')!;
  const button = completion.querySelector<HTMLButtonElement>('[data-user-message-actions] button')!;
  completion.dataset.testid = 'completion-copy-row';
  button.dataset.testid = 'completion-copy-button';
  const replyCopy = host.querySelector<HTMLButtonElement>('[data-item-id="answer"] [data-user-message-actions] button')!;
  expect(replyCopy, 'the reply bubble has its own copy action').not.toBeNull();
  expect(completion.querySelectorAll('button')).toHaveLength(1);
  expect(button.className).toBe(replyCopy.className);
  expect(button.textContent).toBe('');
  expect([button.getAttribute('aria-label'), button.title]).toEqual(['Copy', 'Copy']);
  expect([replyCopy.getAttribute('aria-label'), replyCopy.title]).toEqual(['Copy', 'Copy']);
  await hoverAway(host);
  await untilStable('unhovered copy settles', () => getComputedStyle(button).opacity);
  expect(getComputedStyle(button).opacity, 'the copy button shows without hover').toBe('0');
  expect(getComputedStyle(button).pointerEvents).toBe('none');
  await page.getByTestId('completion-copy-row').hover();
  await untilStable('hovered copy settles', () => getComputedStyle(button).opacity);
  expect(completion.matches(':hover'), 'the real pointer is on the end row').toBe(true);
  expect(getComputedStyle(button).opacity, 'hovering reveals the actual copy control').toBe('1');
  expect(getComputedStyle(button).pointerEvents).toBe('auto');
  expect(getComputedStyle(replyCopy).opacity, 'hovering the end row leaked into the reply above').toBe('0');
  await page.getByTestId('completion-copy-button').click();
  expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('message_send\nreplied (id=msg:sent)');
  const reply = host.querySelector<HTMLElement>('[data-agent-conversation-message="answer"]')!;
  reply.dataset.testid = 'reply-copy-row';
  // A focused action stays visible; clicking the other row releases that focus.
  await page.getByTestId('reply-copy-row').click();
  await until('reply copy shows without the end action leaking', () => getComputedStyle(replyCopy).opacity === '1' && getComputedStyle(button).opacity === '0');
  expect(getComputedStyle(replyCopy).pointerEvents).toBe('auto');
  expect(getComputedStyle(button).pointerEvents).toBe('none');
  const caches = createChatCaches();
  const measured = turnCompletionUnitDef.measure(
    { kind: 'turn-completion', id: 'tool-only:completion', turnId: TURN.id, text: 'message_send' },
    { theme: context.theme, width: 640, isCollapsed: () => false, expanded: () => false, caches, expandedId: null },
    turnCompletionUnitDef.vars!,
  );
  expect(completion.offsetHeight).toBe(measured);
  caches.clearAll();
});

it('settles a tool-only turn in the conversation layout', async () => {
  const { state, host } = mount('none', true);
  const process = '[data-slot="turn-process"][data-turn-id="tool-only"]';
  const running = () => host.querySelector(`${process}[data-live="true"]`);
  const settled = () => host.querySelector(`${process}[data-live="false"]`);
  const toolRun = () => host.querySelector('[data-slot="tool-run"][data-turn-id="tool-only"][data-step-count="1"]');
  const completion = () => host.querySelector('[data-slot="turn-completion"][data-turn-id="tool-only"]');
  state.transcript.activeTurn.set(TURN);
  await until('the running process and its tool are visible', () => running() != null && toolRun() != null);
  expect(settled()).toBeNull();
  expect(completion()).toBeNull();

  state.transcript.activeTurn.commit();
  expect(state.transcript.state.turnStatus, 'tool-only turn stops running on commit').toBe('done');
  await until('the conversation keeps the completed process', () => settled() != null);
  expect(running()).toBeNull();
  await until('the completed conversation offers its result actions', () => completion() != null);
  expect(completion()?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy');
});

it('an unknown replay ending does not acquire end actions', async () => {
  const { state, host, toolRow } = mount();
  state.transcript.history.seed([{ ...TURN, endedAt: 17_000 }]);
  await until('the replayed tool row is visible', () => toolRow()?.textContent?.includes('message_send') === true);
  expect(host.querySelector('[data-slot="turn-completion"]')).toBeNull();
});

it.each(['', '[NO_REPLY]'])('an invisible final value %j does not create another copyable assistant reply', async (text) => {
  const { state, host } = mount();
  state.transcript.history.seed([{
    ...TURN, endedAt: 17_000, outcome: { kind: 'done' },
    items: [...TURN.items, { kind: 'message', id: 'empty-final', seq: 2, role: 'assistant', text }],
  }]);
  await until('end actions mounted', () => host.querySelector('[data-slot="turn-completion"]') != null);
  expect(host.querySelectorAll('[data-slot="turn-completion"] button')).toHaveLength(1);
  expect(host.querySelector('[data-item-id="empty-final"]')).toBeNull();
});

it.each(['tail', 'end'] as const)('keeps the final row above a growing composer and its fade (%s)', async (alignment) => {
  const { state, host, view } = mount('slot');
  state.transcript.history.seed([{
    ...TURN, outcome: { kind: 'done' }, endedAt: 17_000,
    items: [TURN.items[0], { kind: 'message', id: 'answer', seq: 1, role: 'assistant', text: 'Visible answer.\n\n'.repeat(60) }],
  }]);
  await until('composer slot and answer mounted', () => view.composerSlot != null && host.querySelector('[data-item-id="answer"]') != null);
  const slot = view.composerSlot!;
  const composer = document.createElement('div');
  composer.style.height = '120px';
  slot.append(composer);
  const scroll = host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  const settle = () => untilStable('scroll and composer settle', () => [scroll.scrollTop, scroll.scrollHeight, slot.getBoundingClientRect().height]);
  await settle();
  if (alignment === 'end') view.scrollToItem('answer', { align: 'end' });
  else view.scrollToBottom();
  await settle();
  const clearance = () => slot.getBoundingClientRect().top - host.querySelector<HTMLElement>('[data-item-id="answer"]')!.getBoundingClientRect().bottom;
  expect(clearance()).toBeGreaterThanOrEqual(CHAT_COMPOSER_EDGE_FADE_PX + 31);
  const before = slot.getBoundingClientRect().height;
  composer.style.height = '240px';
  await until('composer genuinely grew', () => slot.getBoundingClientRect().height > before);
  await settle();
  expect(clearance()).toBeGreaterThanOrEqual(CHAT_COMPOSER_EDGE_FADE_PX + 31);
});

it('keeps the last unit of one item end-aligned as the composer grows', async () => {
  // Production messages currently use one unit. Exercise the engine's supported
  // multi-unit item contract independently of that presentation choice.
  const segment = SEGMENTERS.message.segment;
  vi.spyOn(SEGMENTERS.message, 'segment').mockImplementation((item, ctx) => {
    const original = segment(item, ctx);
    if (item.id !== 'answer') return original;
    return ['First segment.', 'Middle segment.', 'Last segment.'].map((text, index) => ({
      ...original[0], id: `${item.id}#part-${index}`,
      data: { ...item, id: `${item.id}-part-${index}`, text: `${text}\n\n${'Paragraph content.\n\n'.repeat(5)}` },
    }));
  });
  const { state, host, view } = mount('slot');
  state.transcript.history.seed(['before', 'answer', 'after'].map<TranscriptTurn>((id, seq) => ({
    ...TURN, id: `turn-${id}`, seq, outcome: { kind: 'done' }, endedAt: 17_000,
    items: [
      { kind: 'message', id: `prompt-${id}`, seq: 0, role: 'user', text: id },
      { kind: 'message', id, seq: 1, role: 'assistant', text: id === 'answer' ? 'The multi-unit answer.' : 'Other content.\n\n'.repeat(30) },
    ],
  })));
  await until('composer slot mounts', () => view.composerSlot != null);
  const slot = view.composerSlot!;
  const composer = document.createElement('div');
  composer.style.height = '120px';
  slot.append(composer);
  const scroll = host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  const settle = () => untilStable('multi-unit end alignment settles', () => [
    scroll.scrollTop, scroll.scrollHeight, slot.getBoundingClientRect().height,
  ]);
  await settle();
  view.scrollToItem('answer', { align: 'end' });
  await settle();
  const lastRow = () => [...host.querySelectorAll<HTMLElement>('[data-item-id="answer"]')]
    .find((row) => row.textContent?.includes('Last segment.'));
  expect(lastRow(), 'last source unit is rendered').toBeDefined();
  expect(host.querySelectorAll('[data-item-id="answer"]')).toHaveLength(3);
  const clearance = () => slot.getBoundingClientRect().top - lastRow()!.getBoundingClientRect().bottom;
  const expected = CHAT_COMPOSER_EDGE_FADE_PX + 32;
  expect(Math.abs(clearance() - expected)).toBeLessThanOrEqual(1);
  const before = slot.getBoundingClientRect().height;
  composer.style.height = '240px';
  await until('multi-unit composer grew', () => slot.getBoundingClientRect().height > before);
  await settle();
  expect(lastRow(), 'composer growth lost the last source unit').toBeDefined();
  expect(Math.abs(clearance() - expected)).toBeLessThanOrEqual(1);
});
