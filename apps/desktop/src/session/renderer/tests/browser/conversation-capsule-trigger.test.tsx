// The conversation capsule on a chat's card (第 16 版 #8): the name ChatBlockHead draws into the chat's title slot is the
// card's trigger, and it fills the whole capsule — a short name in the capsule's minimum width still opens the card from
// the capsule's empty sides, ❌ only from the text.
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { commandRegistry } from '@renderer/lib/commands/registry';
import type { ChatItem } from '@gugu/core/shared/types/chat';
import { ChatBlockHead } from '@/components/chat/ChatBlockHead';
import { ChatTabChip } from '@renderer/features/chats/chat-tabs/chat-panes';
import { ChatWorkspaceTabContext } from '@renderer/features/tabs/chat-workspace-context';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { readDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences';

import { initializeGroupDetailsEntryHint, useGroupDetailsEntryHintCompletion } from '@/lib/messages/groupDetailsEntryHint';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { closeInfoTab, infoTabOf, openInfoTab } from '@renderer/features/chats/chat-tabs/chat-layouts';

import { useMobxReading } from '@/lib/mobxReadable';

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => writeDevicePreferences({ groupDetailsEntryHint: false }));
afterEach(() => { harness?.cleanup(); closeInfoTab(chat.id); publishChatSummaries([]); writeDevicePreferences({ groupDetailsEntryHint: false }); });

const chat = { id: 'chat-1', kind: 'group', name: 'w' } as unknown as ChatItem;

function Capsule({ kind = 'group', visible = true }: { kind?: 'group' | 'dm' | 'topic'; visible?: boolean }) {
  const infoShown = useMobxReading(() => Boolean(infoTabOf(chat.id)?.shown), []);
  useGroupDetailsEntryHintCompletion(visible && kind === 'group' && infoShown);
  // The chat's title slot (ChatPartSlot part="title"): the element the chat's head portals its name into.
  const [title, setTitle] = useState<HTMLElement | null>(null);
  return (
    <ChatWorkspaceTabContext.Provider value={{ role: 'capsule', layout: null as never }}>
      <div style={{ position: 'relative', width: 600, height: 48 }}>
        <ChatTabChip tab={null as never} host={null as never} focused label="w" menu={undefined}
          labelSlot={<span ref={setTitle} className="flex min-w-0 flex-1" data-chat-part="title" />} />
      </div>
      <ChatBlockHead host={{ icon: null, title }} chat={{ ...chat, kind }} name="w" avatar={null} isAgent={false} />
    </ChatWorkspaceTabContext.Provider>
  );
}

it('a one-letter name: the trigger covers the whole capsule, so its empty sides open the card too', async () => {
  harness = createReactHarness();
  await harness.render(<Capsule />);
  const capsule = document.querySelector<HTMLElement>('[data-chat-workspace-title]')!.getBoundingClientRect();
  const trigger = document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!.getBoundingClientRect();
  expect(capsule.width).toBeGreaterThanOrEqual(68);
  expect([trigger.left, trigger.top, trigger.width, trigger.height]).toEqual([capsule.left, capsule.top, capsule.width, capsule.height]);
  // A point near the capsule's left end, well clear of the name, hits the trigger.
  const hit = document.elementFromPoint(capsule.left + 4, capsule.top + capsule.height / 2);
  expect(hit?.closest('[data-testid="conversation-capsule"]')).not.toBeNull();
});

it.each(['group', 'dm', 'topic'] as const)('entry hints only decorate groups: %s', async kind => {
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <Capsule kind={kind} />);
  const trigger = document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!;
  expect(!!document.querySelector('[data-testid="group-details-entry-dot"]')).toBe(kind === 'group');
  await userEvent.click(trigger);
  const row = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="conversation-card-details"]'));
  expect(row.classList.contains('group-details-entry-row')).toBe(kind === 'group');
  expect(!!row.querySelector('.group-details-entry-label')).toBe(kind === 'group');
  if (kind === 'group') {
    expect(getComputedStyle(row, '::after').animationIterationCount).toBe('1');
    // Opening only the title popover does not complete the Details tour.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => !document.querySelector('[data-testid="conversation-card"]'));
    await userEvent.click(trigger);
    const reopened = await waitFor(() => document.querySelector<HTMLElement>('.group-details-entry-row'));
    expect(reopened.querySelector('.group-details-entry-label')).not.toBeNull();
  }
});

it.each(['group', 'dm', 'topic'] as const)('visiting Details completes the device hint only for a group: %s', async kind => {
  publishChatSummaries([{ id: chat.id, kind, name: 'w', calls: 0, first_unread: null }]);
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <Capsule kind={kind} />);
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!);
  // The actual card action opens the shared Details tab; just opening its popover above leaves the preference on.
  expect(readDevicePreferences().groupDetailsEntryHint).toBe(true);
  await userEvent.click(await waitFor(() => document.querySelector<HTMLElement>('[data-testid="conversation-card-details"]')));
  expect(infoTabOf(chat.id)?.shown).toBe(true);
  await waitFor(() => readDevicePreferences().groupDetailsEntryHint === (kind !== 'group'));
  initializeGroupDetailsEntryHint(); // A later launch must not enable the completed tour again.
  expect(readDevicePreferences().groupDetailsEntryHint).toBe(kind !== 'group');
  if (kind === 'group') {
    expect(document.querySelector('[data-testid="group-details-entry-dot"]')).toBeNull();
    await userEvent.click(document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!);
    const row = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="conversation-card-details"]'));
    expect(row.querySelector('.group-details-entry-label')).toBeNull();
    writeDevicePreferences({ groupDetailsEntryHint: true });
    await waitFor(() => document.querySelector('[data-testid="group-details-entry-dot"]'));
  }
});

it('retained Details in a hidden chat does not complete the tour until that chat becomes visible', async () => {
  publishChatSummaries([{ id: chat.id, kind: 'group', name: 'w', calls: 0, first_unread: null }]);
  openInfoTab(chat.id, 'main');
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <Capsule visible={false} />);
  expect(readDevicePreferences().groupDetailsEntryHint).toBe(true);
  await renderWithAppProviders(harness, <Capsule visible />);
  await waitFor(() => readDevicePreferences().groupDetailsEntryHint === false);
});

it('a restored visible group Details tab completes the tour on mount', async () => {
  publishChatSummaries([{ id: chat.id, kind: 'group', name: 'w', calls: 0, first_unread: null }]);
  openInfoTab(chat.id, 'main');
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <Capsule />);
  await waitFor(() => readDevicePreferences().groupDetailsEntryHint === false);
  expect(document.querySelector('[data-testid="group-details-entry-dot"]')).toBeNull();
});

it('turning the switch off removes both cues from an already open group card, and back on restores them', async () => {
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <Capsule />);
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!);
  await waitFor(() => document.querySelector('.group-details-entry-row'));
  writeDevicePreferences({ groupDetailsEntryHint: false });
  await waitFor(() => !document.querySelector('[data-testid="group-details-entry-dot"]') && !document.querySelector('.group-details-entry-label'));
  expect(document.querySelector('[data-testid="conversation-card-details"]')).not.toBeNull();
  writeDevicePreferences({ groupDetailsEntryHint: true });
  await waitFor(() => document.querySelector('[data-testid="group-details-entry-dot"]') && document.querySelector('.group-details-entry-label'));
});

function ConversationTab({ kind, name = 'w' }: { kind: 'group' | 'dm'; name?: string }) {
  const [title, setTitle] = useState<HTMLElement | null>(null);
  return <ChatWorkspaceTabContext.Provider value={{ role: 'conversation', layout: { showChatWorkspaceConversation() {} } as never }}>
    <div style={{ display: 'flex', width: 160, height: 48 }}>
      <ChatTabChip tab={{ isActive: true } as never} host={null as never} focused label={name} menu={undefined}
        labelSlot={<span ref={setTitle} className="flex min-w-0 flex-1" data-chat-part="title" />} />
    </div>
    <ChatBlockHead host={{ icon: null, title }} chat={{ ...chat, kind }} name={name} avatar={null} isAgent={false} />
  </ChatWorkspaceTabContext.Provider>;
}

it.each(['group', 'dm'] as const)('full-view %s tab opens its shared card on right click, with group hints only', async kind => {
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <ConversationTab kind={kind} />);
  const tab = document.querySelector<HTMLElement>('[data-chat-workspace-conversation-tab]')!;
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!);
  expect(document.querySelector('[data-testid="conversation-card"]')).toBeNull();
  await userEvent.click(tab, { button: 'right' });
  const row = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="conversation-card-details"]'));
  expect(!!document.querySelector('[data-testid="group-details-entry-dot"]')).toBe(kind === 'group');
  expect(!!row.querySelector('.group-details-entry-label')).toBe(kind === 'group');
});

it.each(['switch-alpha', '群详情入口提示验收：一个超过页签宽度的长群名 switch-alpha'])('full-view hint stays outside the visible name, including its ellipsis: %s', async name => {
  writeDevicePreferences({ groupDetailsEntryHint: true });
  harness = createReactHarness();
  await harness.render(<ConversationTab kind="group" name={name} />);
  const dot = document.querySelector<HTMLElement>('.group-details-entry-dot')!.getBoundingClientRect();
  const title = document.querySelector<HTMLElement>('[data-chat-block-title]')!;
  const text = title.firstElementChild!;
  const label = text.getBoundingClientRect();
  expect(dot.left - label.right).toBeCloseTo(2, 1);
  expect(dot.right).toBeLessThanOrEqual(title.parentElement!.getBoundingClientRect().right);
  for (let ancestor = title.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (['hidden', 'clip'].includes(getComputedStyle(ancestor).overflowY)) {
      const clip = ancestor.getBoundingClientRect();
      expect(dot.top).toBeGreaterThanOrEqual(clip.top);
      expect(dot.bottom).toBeLessThanOrEqual(clip.bottom);
    }
  }
  if (name !== 'switch-alpha') expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
});

// Owner 11-26: 「点 Search chat history 到 prompt 最终出现」 — the search panel mounts with its input focused in the same
// render the card closes in, and the closing card handed focus back to the name: the prompt was up but typing went nowhere.
function CapsuleWithSearch() {
  const [searching, setSearching] = useState(false);
  useEffect(() => commandRegistry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.globalSearch', hideFromPalette: true, execute: () => setSearching(true) }] }), []);
  return <><Capsule />{searching ? <input autoFocus data-probe="search-input" onKeyDown={(event) => { if (event.key === 'Escape') setSearching(false); }} /> : null}</>;
}

it('search from the card: the search input keeps focus; Escape still returns it to the name', async () => {
  harness = createReactHarness();
  await renderWithAppProviders(harness, <CapsuleWithSearch />);
  const trigger = document.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')!;
  await userEvent.click(trigger);
  await userEvent.click(await waitFor(() => document.querySelector<HTMLElement>('[data-testid="conversation-card-search"]')));
  const input = await waitFor(() => document.querySelector<HTMLElement>('[data-probe="search-input"]'));
  await waitFor(() => !document.querySelector('[data-testid="conversation-card"]'));
  await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
  expect(document.activeElement, 'the search input keeps the focus it took').toBe(input);

  await userEvent.keyboard('{Escape}');
  await userEvent.click(trigger);
  await waitFor(() => document.querySelector('[data-testid="conversation-card"]'));
  await userEvent.keyboard('{Escape}');
  await waitFor(() => !document.querySelector('[data-testid="conversation-card"]'));
  await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
  expect(document.activeElement, 'Escape returns focus to the name').toBe(trigger);
});

async function waitFor<T>(read: () => T, timeout = 3000): Promise<NonNullable<T>> {
  const until = performance.now() + timeout;
  for (;;) {
    const value = read();
    if (value) return value as NonNullable<T>;
    if (performance.now() > until) throw new Error('timed out');
    await new Promise((frame) => requestAnimationFrame(frame));
  }
}
