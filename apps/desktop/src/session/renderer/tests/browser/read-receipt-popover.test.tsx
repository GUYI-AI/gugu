import { createElement, Fragment } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { GROW_CAP } from '@gugu/session-ui/react/growing-list';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerContactsCatalog';
import '@/styles/tokens.css';
import type { ActiveMemberProfile, MemberProfileHandle } from '@/components/memberProfileModels';
import type { MemberProfileCardModel } from '@/components/MemberProfileCard';

const { ReadReceiptPopover } = await import('@/components/ReadReceiptPopover');
const { Popover } = await import('@/components/ui/Popover');

type Member = { id: string; displayName: string; avatar: null; isAgent: boolean; agentStatus?: AgentDisplayStatus; undelivered?: boolean };
const member = (i: number, agentStatus?: AgentDisplayStatus): Member => ({ id: `m${i}`, displayName: `成员 ${i}`, avatar: null, isAgent: !!agentStatus, agentStatus });
const range = (from: number, n: number) => Array.from({ length: n }, (_, k) => member(from + k));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  await page.viewport(900, 700);
  harness = createReactHarness();
});
afterEach(() => harness.cleanup());

const panel = () => document.querySelector<HTMLElement>('[data-testid="receipt"]');
const heads = () => [...panel()!.querySelectorAll('[data-slot="section-label"]')].map((h) => h.textContent);
const names = () => [...panel()!.querySelectorAll('.gg-list-row-title')].map((n) => n.textContent);
const scroller = () => panel()!.firstElementChild as HTMLElement;

// The chat's profile card, drawn as the name it was opened for and a remark box (the real card is MemberProfilePopover, by
// the host, whose popup carries the same data-profile-card).
const profileCard: MemberProfileHandle = Popover.createHandle<ActiveMemberProfile>();
const profileOf = (id: string) => ({ handle: profileCard, payload: { member: { id, displayName: `card ${id}` } as MemberProfileCardModel } });
const cardLayer = (
  <Popover.Root handle={profileCard} modal={false}>
    {({ payload }) => payload ? (
      <Popover.Portal><Popover.Positioner><Popover.Popup data-testid="profile-card" data-profile-card=""><span>{payload.member.displayName}</span><input data-testid="remark" /></Popover.Popup></Popover.Positioner></Popover.Portal>
    ) : null}
  </Popover.Root>
);

async function open(readers: Member[], unreaders: Member[]) {
  const handle = Popover.createHandle<string>();
  await renderWithAppProviders(harness, createElement(Fragment, null,
    createElement(Popover.Trigger, { handle, payload: 'msg-1', render: createElement('button', { 'data-testid': 'ring', style: { margin: 40 } }) }),
    createElement(ReadReceiptPopover, { handle, receiptOf: () => ({ readers, unreaders }), profileOf, testId: 'receipt' }),
    cardLayer));
  document.querySelector<HTMLElement>('[data-testid="ring"]')!.click();
  // The window first mounts the lines in view, then grows by idle slices (@@@growing-list): counted at a fixed frame, the
  // count depends on whether a slice already ran (CI: 166 vs 102). Counted once every preview line (20 a group) is mounted,
  // two receipts compare in the same state, and the count is the whole collapsed list's.
  const lines = Math.min(readers.length, 20) + Math.min(unreaders.length, 20);
  await until('receipt list grown', () => !!panel() && names().length === lines);
  return { nodes: panel()!.querySelectorAll('*').length };
}

describe('read receipt list', () => {
  it('is one column: read above unread, card as wide as its names', async () => {
    await open([member(1), member(2), { ...member(3), displayName: '测试号与票务（P4 分流） 2' }], range(4, 2));
    expect(heads()).toEqual(['已读3', '未读2']);
    expect(names()).toEqual(['成员 1', '成员 2', '测试号与票务（P4 分流） 2', '成员 4', '成员 5']);
    const width = panel()!.getBoundingClientRect().width;
    expect(width).toBeGreaterThanOrEqual(200);
    expect(width).toBeLessThanOrEqual(320);
    // 名字不截断:最长那位的标题没有溢出。
    for (const title of panel()!.querySelectorAll<HTMLElement>('.gg-list-row-title')) expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  });

  it('opens the profile card of the person a row names, and closes it on a second press', async () => {
    await open([member(1)], [member(2)]);
    const row = () => panel()!.querySelector<HTMLElement>('[data-receipt-member="m2"]')!;
    row().click();
    await until('the card opened for that reader', () => document.querySelector('[data-testid="profile-card"]')?.textContent === 'card m2');
    expect(row().hasAttribute('data-popup-open')).toBe(true);
    row().click();
    await until('a second press closes it', () => !document.querySelector('[data-testid="profile-card"]'));
  });

  it('stays open, and the card in place, while the card is used', async () => {
    await open([member(1)], [member(2)]);
    panel()!.querySelector<HTMLElement>('[data-receipt-member="m2"]')!.click();
    const card = () => document.querySelector<HTMLElement>('[data-testid="profile-card"]');
    await until('the card opened', () => !!card());
    // Read once its open transition is over: two polls apart, the same box.
    let last = '';
    await until('the card settled', () => { const was = last; last = JSON.stringify(card()!.getBoundingClientRect()); return last === was; });
    const placed = card()!.getBoundingClientRect().toJSON();
    // A real press: pointerdown, focus moving out of the list into the card, click; then typing.
    await userEvent.click(card()!.querySelector('input')!);
    await userEvent.keyboard('同事');
    await new Promise((done) => setTimeout(done, 300));
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector('[data-receipt-member="m2"]')!.hasAttribute('data-popup-open')).toBe(true);
    expect(card()!.querySelector('input')!.value).toBe('同事');
    expect(card()!.getBoundingClientRect().toJSON()).toEqual(placed);
    // A press outside both still closes the list.
    await userEvent.click(document.body, { position: { x: 5, y: 690 } });
    await until('a press outside closes the list', () => !panel());
  });

  // The phone draws the same list (ChatAreaPanel renders this one popover on both shells) and opens the same card, as a
  // phone member row does (MemberListPanel): only the card's own layer differs (a bottom sheet, MemberProfileRoot).
  it('opens the card from a row on the phone too', async () => {
    await page.viewport(390, 844);
    await open([member(1)], []);
    expect(panel()!.getBoundingClientRect().width).toBeLessThanOrEqual(304);
    panel()!.querySelector<HTMLElement>('[data-receipt-member="m1"]')!.click();
    await until('the card opened on the phone', () => document.querySelector('[data-testid="profile-card"]')?.textContent === 'card m1');
  });

  it('shows one 全部已读 section when nobody is left unread', async () => {
    await open([member(1)], []);
    expect(heads()).toEqual(['全部已读']);
    expect(names()).toEqual(['成员 1']);
  });

  it('puts online agents first among the unread, keeping the rest in order', async () => {
    await open([member(1)], [member(2), member(3, 'offline'), member(4, 'working'), member(5), member(6, 'idle')]);
    expect(names()).toEqual(['成员 1', '成员 4', '成员 6', '成员 2', '成员 5', '成员 3']);
  });

  it('says on its own row which agent the message never reached', async () => {
    await open([member(1)], [{ ...member(2, 'offline'), undelivered: true }, member(3)]);
    const rows = [...panel()!.querySelectorAll('.gg-list-row')].map((row) => row.textContent);
    expect(rows).toEqual(['成员 1', '成员 3', '成员 2所在实例未运行、未送达']);
  });

  it('opens a 2000-member receipt with the nodes of a 200-member one, both groups in view', async () => {
    const mid = await open(range(1, 100), range(101, 100));
    harness.cleanup(); harness = createReactHarness();
    const big = await open(range(1, 1000), range(1001, 1000));
    expect(big.nodes).toBe(mid.nodes);
    // 每组先 20 位,其余收进「还有 N 位」:滚到底就看到未读那组的开头。
    // In view, not mounted: once grown the window also holds the read group's 「还有 980 位」, scrolled out above.
    const shown = () => {
      const box = scroller().getBoundingClientRect();
      return [...panel()!.querySelectorAll<HTMLButtonElement>('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; });
    };
    const more = () => shown().map((b) => b.textContent);
    scroller().scrollTop = 1e6;
    await until('collapsed unread head in view', () => more().includes('还有 980 位') && names().includes('成员 1020'));
    expect(more()).toEqual(['还有 980 位']);
    expect(heads().at(-1)).toBe('未读1000');

    // 展开以后不会把 1000 位全挂上(每组空闲时最多长到 GROW_CAP 行);滚到底,吸在顶上的是「未读」。
    shown()[0]!.click();
    await until('unread group expanded', () => !more().includes('还有 980 位'));
    scroller().scrollTop = 1e6;
    await until('last unread member mounted', () => names().includes('成员 2000'));
    expect(panel()!.querySelectorAll('.gg-list-row').length).toBeLessThanOrEqual(2 * GROW_CAP);
    const top = scroller().getBoundingClientRect().top;
    const stuck = [...panel()!.querySelectorAll<HTMLElement>('[data-slot="section-label"]')].find((h) => Math.abs(h.getBoundingClientRect().top - top) < 1);
    expect(stuck?.textContent).toBe('未读1000');
  });
});
