import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { act } from 'react';
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }));
const { MessageBubble } = await import('@/components/chat/MessageBubble');

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => { harness?.cleanup(); });

const LONG = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of a long message that keeps going`).join('\n');

/** The list is the scroller and the gg-chat-list container, as MessageList's scroller is. */
async function mount({ isMine = false, width = 1000, phone = false, content = 'A short message' } = {}) {
  await page.viewport(1280, 800);
  harness = createReactHarness();
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = `position:fixed;left:20px;top:20px;width:${width}px;height:500px;overflow-y:auto;container:gg-chat-list / inline-size`;
  harness.container.dataset.testid = 'chat-message-list';
  await renderWithAppProviders(harness, <>
    {['previous', 'target', 'next'].map((id) => <MessageBubble key={id}
      msg={message({ id, is_mine: isMine, content: id === 'target' ? content : `${id} message` })}
      isGroup compactMobile={phone} groupedWithPrev={id !== 'previous'} groupedWithNext={id !== 'next'} readReceiptRead={0} readReceiptTotal={2}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />)}
  </>);
  const bubble = harness.container.querySelectorAll<HTMLElement>('[data-testid="message-bubble-action-target"]')[1]!;
  return { bubble, row: bubble.closest<HTMLElement>('[data-message-actions-row]')! };
}

async function hover(row: HTMLElement, bubble: HTMLElement) {
  await userEvent.hover(bubble);
  await until('the row shows its buttons', () => !!row.querySelector('[data-testid="message-hover-actions"]') && getComputedStyle(row.querySelector('[data-testid="message-hover-actions"]')!).opacity === '1');
  return row.querySelector<HTMLElement>('[data-testid="message-hover-actions"]')!;
}

const visibleButtons = (bar: HTMLElement) => [...bar.querySelectorAll('button')].filter((button) => getComputedStyle(button).display !== 'none');

it.each([false, true])('grows the bar in the row beside the bubble, centred, without moving the bubble (isMine: %s)', async (isMine) => {
  const { bubble, row } = await mount({ isMine });
  const before = bubble.getBoundingClientRect();
  const bar = await hover(row, bubble);
  const after = bubble.getBoundingClientRect(), box = bar.getBoundingClientRect();
  expect(after.toJSON(), 'showing the buttons never moves the bubble').toEqual(before.toJSON());
  expect(document.querySelectorAll('[data-testid="message-hover-actions"]'), 'only the hovered row has buttons').toHaveLength(1);
  expect(row.contains(bar), 'the bar is part of the message row, not a layer elsewhere in the document').toBe(true);
  if (isMine) expect(box.right, 'mine: left of the bubble, past the read ring').toBeLessThanOrEqual(after.left - 15);
  else expect(box.left, 'others: right of the bubble').toBeGreaterThanOrEqual(after.right);
  expect(box.top + box.height / 2).toBeCloseTo(after.top + after.height / 2, 0);
  expect(visibleButtons(bar).every((button) => !!button.getAttribute('aria-label'))).toBe(true);
  expect(visibleButtons(bar)).toHaveLength(3);
  await userEvent.hover(harness.container.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!);
  await until('leaving the row hides the buttons', () => getComputedStyle(bar).opacity === '0');
});

it('stops at the visible edge when a long bubble is half scrolled out, and returns to centre', async () => {
  const { bubble, row } = await mount({ content: LONG });
  const bar = await hover(row, bubble);
  const list = harness.container;
  const centred = () => Math.abs(bar.getBoundingClientRect().top + bar.offsetHeight / 2 - (bubble.getBoundingClientRect().top + bubble.offsetHeight / 2)) < 1;
  expect(bubble.offsetHeight, 'the bubble is taller than the list').toBeGreaterThan(list.clientHeight);
  // Scroll until the bubble's midline is above the list's top.
  await act(async () => { list.scrollTop = bubble.offsetTop + bubble.offsetHeight / 2 + 100 - list.offsetTop; });
  await until('scrolled', () => bubble.getBoundingClientRect().top + bubble.offsetHeight / 2 < list.getBoundingClientRect().top);
  const top = list.getBoundingClientRect().top;
  expect(bar.getBoundingClientRect().top).toBeCloseTo(top + 8, 0);
  expect(bar.getBoundingClientRect().bottom, 'never leaves the bubble').toBeLessThanOrEqual(bubble.getBoundingClientRect().bottom + 0.5);
  await act(async () => { list.scrollTop = 0; });
  await until('back at the top', () => list.scrollTop === 0);
  // With the midline in view again the bar is centred, or at the bottom edge if the midline is below it.
  const bottom = list.getBoundingClientRect().bottom;
  expect(centred() || Math.abs(bar.getBoundingClientRect().bottom - (bottom - 8)) < 1).toBe(true);
});

it('collapses to a single ⋯ in a narrow chat, whose menu carries the emoji row and reply', async () => {
  const { bubble, row } = await mount({ width: 420 });
  const bar = await hover(row, bubble);
  const buttons = visibleButtons(bar);
  expect(buttons).toHaveLength(1);
  expect(bar.getBoundingClientRect().left).toBeGreaterThanOrEqual(bubble.getBoundingClientRect().right);
  const more = buttons[0]!;
  const anchor = more.getBoundingClientRect();
  await userEvent.click(more);
  await until('the menu opens', () => !!document.querySelector('[data-testid="message-action-menu"]'));
  await until('its emoji row loads', () => !!document.querySelector('[data-testid="message-action-menu"] [role="group"]'));
  expect(getComputedStyle(more).display, 'an open menu keeps ⋯ on screen').not.toBe('none');
  expect(more.hasAttribute('data-popup-open'), '⋯ shows its pressed background while the menu is open').toBe(true);
  const sep = document.querySelector('[data-testid="message-action-menu"] [role="separator"]');
  expect(sep, 'a divider between the emoji row and Reply').not.toBeNull();
  expect(sep!.previousElementSibling?.querySelector('[role="group"]') ?? sep!.previousElementSibling?.matches('[role="group"]'), 'the divider follows the emoji row').toBeTruthy();
  const menu = document.querySelector('[data-testid="message-action-menu"]')!.getBoundingClientRect();
  expect(Math.min(Math.abs(menu.top - anchor.bottom), Math.abs(menu.bottom - anchor.top)), 'the menu opens at ⋯').toBeLessThan(16);
  expect(document.querySelector('[data-testid="message-action-reply"]')).not.toBeNull();
});

it('opens a plain action menu from ⋯ in a wide chat', async () => {
  const { bubble, row } = await mount();
  const bar = await hover(row, bubble);
  await userEvent.click(visibleButtons(bar)[2]);
  await until('the menu opens', () => !!document.querySelector('[data-testid="message-action-menu"]'));
  expect(document.querySelector('[data-testid="message-action-menu"] [role="group"]'), 'the 🙂 button is on screen, so no emoji row').toBeNull();
  expect(getComputedStyle(bar).opacity, 'an open menu keeps the bar shown').toBe('1');
});

it('has no bar and no reserved slot on the phone', async () => {
  const { bubble, row } = await mount({ phone: true });
  await userEvent.hover(bubble);
  expect(row.querySelector('.gg-msg-actions-slot')).toBeNull();
  expect(document.querySelector('[data-testid="message-hover-actions"]')).toBeNull();
});
