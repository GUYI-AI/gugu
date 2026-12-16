/**
 * 手机长按消息(owner 11-05 方案 A):气泡浮起,回应条在它上方、动作列表在它下方,三样都在屏内、彼此不压。
 * 气泡比剩下的空间还高(长消息、滚到一半)时,只露手指附近那一截 —— 从前这种情况菜单被推到屏幕底部、
 * 看上去像半屏抽屉(owner 11-05 实拍),更早还翻到过屏幕外(owner 10-27)。
 * 短气泡是阳控:放得下就原地浮起,不挪也不裁。
 */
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
afterEach(() => { harness?.cleanup(); vi.restoreAllMocks(); document.documentElement.removeAttribute('data-phone-root'); });

const W = 390, H = 844;
// [气泡容器 top, 正文重复倍数]。两个长消息都要超过视口；不能靠旧字号刚好撑到菜单的空间上限。
const cases = { 'short-top': [60, 1], 'short-middle': [400, 1], 'short-bottom': [H - 140, 1], 'tall-middle': [120, 26], 'tall-scrolled': [-200, 40], 'tall-visual-viewport': [0, 40] } as const;

it.each(Object.keys(cases))('phone long-press lifts the bubble with reactions above and actions below, all on screen: %s', async (name) => {
  const [top, reps] = cases[name as keyof typeof cases];
  const reduced = name === 'tall-visual-viewport';
  const width = reduced ? 347 : W;
  await page.viewport(width, H);
  const visual = window.visualViewport!;
  const visibleTop = reduced ? 150 : 0;
  const visibleHeight = reduced ? 494 : H;
  if (reduced) {
    vi.spyOn(visual, 'offsetTop', 'get').mockReturnValue(visibleTop);
    vi.spyOn(visual, 'height', 'get').mockReturnValue(visibleHeight);
  }
  harness = createReactHarness();
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = `position:fixed;left:0;top:${top}px;width:${width}px`;
  harness.container.dataset.testid = 'chat-message-list';
  // As in the app: the list sits in the phone shell, and <html> says phone for the menu layer outside it (@@@phone-root).
  harness.container.setAttribute('data-phone-shell', '');
  document.documentElement.setAttribute('data-phone-root', '');
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 't', is_mine: false, content: 'Long message line. '.repeat(reps * 4) })}
    isGroup compactMobile onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />);
  const target = harness.container.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!;
  const b = target.getBoundingClientRect();
  const touchY = Math.min(Math.max(b.top + b.height / 2, 100), H - 100);
  await act(async () => { target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: touchY })); });
  await until('menu opens', () => !!document.querySelector('[data-testid="message-action-menu"]') && !!document.querySelector('.gg-phone-menu-reactions [role="menuitem"]'));
  const layer = document.querySelector<HTMLElement>('.gg-phone-menu')!;
  await until('settled', () => [...layer.querySelectorAll<HTMLElement>('*')].flatMap((el) => el.getAnimations()).every((a) => a.playState === 'finished'));
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const [reactions, preview, list] = [box('.gg-phone-menu-reactions'), box('.gg-phone-menu-preview'), box('[data-testid="message-action-menu"]')];
  for (const [label, r] of [['reactions', reactions], ['bubble', preview], ['actions', list]] as const) {
    expect(r.top, `${label} runs off the top`).toBeGreaterThanOrEqual(visibleTop);
    expect(r.bottom, `${label} runs off the bottom`).toBeLessThanOrEqual(visibleTop + visibleHeight);
  }
  if (reduced) {
    for (const selector of ['.gg-phone-menu-reactions [role="menuitem"]', '[data-testid="message-action-menu"] [role="menuitem"]']) {
      const control = document.querySelector(selector)!;
      const r = control.getBoundingClientRect();
      expect(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(selector)).toBe(control);
    }
  }
  // 浮起放大 1.035,上下各多出约 1.5%:相邻两块之间至少还留着缝。
  expect(reactions.bottom, 'reactions sit above the bubble').toBeLessThanOrEqual(preview.top);
  expect(list.top, 'actions sit below the bubble').toBeGreaterThanOrEqual(preview.bottom);
  expect(target.style.visibility, 'the bubble in the list gives way to the lifted copy').toBe('hidden');
  // The lifted copy is laid out like the bubble it copies: outside the shell it once kept desktop room for the star and
  // wrapped one line more, so the menu cut its last line and time in half.
  const copy = document.querySelector<HTMLElement>('.gg-phone-menu-preview > *')!;
  expect(getComputedStyle(copy).getPropertyValue('--msg-star-space'), 'the copy keeps the phone star room').toBe(getComputedStyle(target).getPropertyValue('--msg-star-space'));
  expect(copy.offsetHeight, 'the copy is as tall as the bubble').toBe(target.offsetHeight);
  if (name.startsWith('short')) expect(preview.height, 'a short message is shown whole').toBeGreaterThanOrEqual(b.height);
  if (name === 'short-middle') expect(Math.abs(preview.top + preview.height * 0.0175 / 1.035 - b.top), 'room to spare: lifted in place').toBeLessThan(2);
  if (name.startsWith('tall')) {
    expect(b.height, 'the long fixture really exceeds the viewport').toBeGreaterThan(H);
    expect(preview.height, 'a long message shows only the part near the finger').toBeLessThan(b.height);
    expect(layer.querySelector('.gg-phone-menu-preview')!.matches('[data-clipped-top], [data-clipped-bottom]')).toBe(true);
  }
  // A tap on the dimmed background (not on any of the three) closes it: the full-screen layer lets it through to the backdrop.
  // The layout keeps an 8px margin, so the corner is always empty (and inside Base UI's full-screen positioner).
  const hit = document.elementFromPoint(width - 2, visibleTop + visibleHeight - 2)!;
  expect(hit.classList.contains('gg-phone-menu-scrim'), `an empty spot hits the backdrop, not ${hit.className}`).toBe(true);
  await userEvent.click(hit, { position: { x: width - 2, y: visibleTop + visibleHeight - 2 } });
  await until('closed', () => !document.querySelector('.gg-phone-menu'));
  expect(target.style.visibility, 'the bubble is back').toBe('');
});
