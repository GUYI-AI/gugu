/**
 * #6908 手机上的弹层(Sheet)放不下时,得有一块能滚,该点的都点得到。手机视口、真 Chromium、真 CSS、真组件,数据换成长的:
 *   · 群成员资料卡,995 字简介 + 群主的管理块;
 *   · 好友 / 入群申请详情,60 行附言;
 *   · 从别的 App 分享 30 个文件进来的「发送到」页。
 * 10-07(owner「手机端创建新 agent……那些设置经常超出竖直长度,又没有滚动条」):放不下的部分改由 Sheet 自己滚
 * (sheetMotion.ts @@@sheet-scroll),❌ 再由调用方各自指定滚动区。新增一格:任意一张手机抽屉,内容里没有任何滚动区,
 * 也能滚到最后一行。
 * 判滚动只用真滚轮(userEvent.wheel → page.mouse.wheel)。❌ 改 scrollTop:脚本连 overflow:hidden 的盒子也滚得动,人滚不动。
 */
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { Sheet } from '@/components/ui/Sheet';
import { MemberProfilePopover } from '@/components/MemberProfilePopover';
import { RequestDetailSheet } from '@/components/requests/RequestDetailSheet';
import { ShareIntakeSheet } from '@/mobile/share-intake/ShareIntakeSheet';
import type { MemberProfileCardModel } from '@/components/MemberProfileCard';
import type { ChatItem } from '@gugu/core/shared/types/chat';
import { getLocaleSnapshot, LocalizationProvider, setLocalePreference } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/styles/tokens.css';
import '@/mobile/phone-look.css';
import '@/components/session-watch/agent-watch.css';

// 资料卡、申请详情、发送到页经 lib/supabase 在加载时就建客户端,没有地址会当场抛;浏览器 project 没有 guguTestEnv,这里不连网,给个假地址。
vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
const { CHAT } = vi.hoisted(() => ({
  CHAT: { id: 'chat-1', kind: 'group', name: '长简介', peer_user_id: null, avatar: null, last_message_at: '2026-10-05T00:00:00Z', created_at: '2026-10-05T00:00:00Z', first_unread: null, calls: 0, first_call: null, is_pinned: false } as unknown as ChatItem,
}));
vi.mock('@/store/chatContext', async (original) => ({
  ...(await original<object>()),
  useChatStore: () => ({ chats: [CHAT], identitiesById: {}, profilesById: {}, getImRepository: () => new Promise(() => {}), activeChatId: null, drafts: {}, draftAttachments: {}, setDraft: () => {}, keepDraft: () => {}, setDraftAttachments: () => {} }),
}));
vi.mock('@/store/auth', async (original) => ({ ...(await original<object>()), useAuth: () => ({ user: { id: 'owner', bio: null, email: null } }) }));
vi.mock('@/store/contactsContext', async (original) => ({ ...(await original<object>()), useContactsStore: () => ({ contacts: [], sentRequests: [], updateContactAlias: async () => {} }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatus: () => ({ presence: { presentation: null } }) }));

const previousLocale = getLocaleSnapshot().preference;
let root: Root | null = null;
beforeEach(() => page.viewport(412, 842));
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-phone-root');
  document.documentElement.removeAttribute('data-theme');
  setLocalePreference(previousLocale);
});
const mount = (node: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(node);
};
const sheet = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const inside = (el: Element, box: HTMLElement) => el.getBoundingClientRect().top >= box.getBoundingClientRect().top - 1 && el.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 1;

it('any sheet: content with no scroll area of its own still scrolls to its last row', async () => {
  mount(
    <Sheet onClose={() => {}} mobileFitContent testId="plain-sheet">
      <div>{Array.from({ length: 40 }, (_, i) => <div key={i} style={{ height: 48 }}>row {i + 1}</div>)}</div>
    </Sheet>,
  );
  await until('the sheet is open', () => sheet('plain-sheet') != null);
  const box = sheet('plain-sheet')!;
  const last = [...box.querySelectorAll('div')].find((el) => el.textContent === 'row 40')!;
  await userEvent.wheel(box, { delta: { y: 400 }, times: 10 });
  await until('the last row is inside the sheet', () => inside(last, box));
});

it('member profile: with a 995-character bio the owner still reaches the role select and remove', async () => {
  const bio = Array.from({ length: 15 }, (_, i) => `${i + 1}. 你好，我是做独立游戏的程序员，平时写引擎和工具链，也喜欢拍照、骑车和做饭。最近在研究实时战略游戏里的寻路和编队，欢迎一起聊。`).join(' ');
  const member = { id: 'member-b', guguNumber: 110356, displayName: 'B', avatar: null, bio, email: null, type: 'human', role: 'member', profileScope: 'group' } as MemberProfileCardModel;
  mount(<MemberProfilePopover profile={{ member }} onClose={() => {}} editControls={{ canChangeRole: true, onChangeRole: () => {}, canRemove: true, onRemove: () => {} }} />);
  await until('the card is in the sheet', () => sheet('group-member-profile-menu')?.querySelector('[data-profile-member-id] button') != null);
  const box = sheet('group-member-profile-menu')!;
  const card = box.querySelector<HTMLElement>('[data-profile-member-id]')!;
  const last = [...card.querySelectorAll('button')].at(-1)!;
  await userEvent.wheel(card, { delta: { y: 400 }, times: 10 });
  await until('the last manage control is inside the sheet', () => inside(last, box));
});

it('request detail: a 60-line note keeps who sent it and the footer in the sheet, the note scrolls', async () => {
  const note = Array.from({ length: 60 }, (_, i) => String(i + 1)).join('\n');
  const peer = { id: 'peer-c', display_name: 'Sender C', avatar: null, gugu_number: 110357, type: 'human' as const };
  mount(<RequestDetailSheet peer={peer} context="wants to add you" message={note} footer={<><button type="button">Ignore</button><button type="button">Accept</button></>} onClose={() => {}} />);
  await until('the note is in the sheet', () => sheet('request-detail')?.querySelector('p') != null);
  const box = sheet('request-detail')!;
  const name = [...box.querySelectorAll('div')].find((el) => el.textContent === 'Sender C')!;
  expect.soft(inside(name, box), 'who sent it is inside the sheet').toBe(true);
  expect.soft(inside([...box.querySelectorAll('button')].find((el) => el.textContent === 'Accept')!, box), 'the footer is inside the sheet').toBe(true);
  const text = box.querySelector('p')!;
  const end = document.createRange();
  end.setStart(text.firstChild!, note.length - 2);
  end.setEnd(text.firstChild!, note.length);
  await userEvent.wheel(text, { delta: { y: 400 }, times: 10 });
  await until('the last line of the note is visible', () => end.getBoundingClientRect().bottom <= Math.min(text.getBoundingClientRect().bottom, box.getBoundingClientRect().bottom) + 1);
});

it('share intake: 30 shared files leave the chat list on screen', async () => {
  const files = Array.from({ length: 30 }, (_, i) => new File(['x'], `weekly-${String(i + 1).padStart(2, '0')}.txt`, { type: 'text/plain' }));
  mount(<ShareIntakeSheet share={{ text: null, files, failures: [] }} open onDone={() => {}} onClosed={() => {}} />);
  await until('the chat row is rendered', () => sheet('share-intake-sheet')?.querySelector('[data-pick-row]') != null);
  const box = sheet('share-intake-sheet')!;
  await until('the first chat to send to is on screen', () => inside(box.querySelector('[data-pick-row]')!, box));
});

// L11 复核:预览封顶以后它是 flex 列,放不下时先压里面最小高度为 0 的滚动容器(三行文字、横滑的缩略图) —— 同摘要组被压 53 px 那一条。
it('share intake, mixed: text + 3 images + 25 files keep the text and the thumbnails whole, the chat list stays on screen', async () => {
  const text = '周末出游的路线和预算，大家看一下有没有问题。'.repeat(8);
  const images = Array.from({ length: 3 }, (_, i) => new File(['x'], `photo-${i + 1}.png`, { type: 'image/png' }));
  const files = Array.from({ length: 25 }, (_, i) => new File(['x'], `weekly-${String(i + 1).padStart(2, '0')}.txt`, { type: 'text/plain' }));
  mount(<ShareIntakeSheet share={{ text, files: [...images, ...files], failures: [] }} open onDone={() => {}} onClosed={() => {}} />);
  await until('the chat row is rendered', () => sheet('share-intake-sheet')?.querySelector('[data-pick-row]') != null);
  const box = sheet('share-intake-sheet')!;
  // A translating entrance can round a 56px DOMRect to 55.99993896484375.
  // Measure the settled surface; keep the exact minimum-size assertions below.
  await until('the share sheet entrance finishes', () => box.getAnimations().every(animation => animation.playState === 'finished'));
  const textBox = box.querySelector<HTMLElement>('.gg-si-text')!;
  const thumbs = box.querySelector<HTMLElement>('.gg-si-thumbs')!;
  expect.soft(textBox.getBoundingClientRect().height, 'the text keeps its three lines').toBeGreaterThanOrEqual(3 * parseFloat(getComputedStyle(textBox).fontSize));
  expect.soft(thumbs.getBoundingClientRect().height, 'the thumbnails keep their 56 px').toBeGreaterThanOrEqual(56);
  await until('the first chat to send to is on screen', () => inside(box.querySelector('[data-pick-row]')!, box));
});


it('puts a text share on the same signed preview ruler as a document', async () => {
  await page.viewport(348, 694);
  setLocalePreference('zh-CN');
  document.documentElement.dataset.theme = 'light';
  document.documentElement.setAttribute('data-phone-root', '');
  mount(<LocalizationProvider><ShareIntakeSheet share={{
    text: '分享内容', files: [], failures: [],
  }} open onDone={() => {}} onClosed={() => {}} /></LocalizationProvider>);
  await until('the text share is visible', () => !!sheet('share-intake-sheet')?.querySelector('.gg-si-text'));
  const box = sheet('share-intake-sheet')!;
  await until('the text share entrance finishes', () => box.getAnimations().every(animation => animation.playState === 'finished'));
  const text = box.querySelector('.gg-si-text')!;
  const rect = text.getBoundingClientRect();
  const pill = box.querySelector('.gg-si-preview')!.getBoundingClientRect();
  expect(rect.left).toBeCloseTo(36, 0);
  // The signed pill is 40 tall with its one line centred in it, whole.
  expect(pill.height).toBeCloseTo(40, 0);
  expect(rect.top + rect.height / 2).toBeCloseTo(pill.top + pill.height / 2, 0);
  expect(rect.bottom).toBeLessThanOrEqual(pill.bottom);
  expect(getComputedStyle(text).color).toBe(getComputedStyle(box).color);
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: '__screenshots__/phone-2694-a/F66-text-348x694.png', animations: 'disabled',
  });
});

it('shows the Android-share destination chooser without sending anything on arrival', async () => {
  await page.viewport(348, 694);
  setLocalePreference('zh-CN');
  document.documentElement.dataset.theme = 'light';
  document.documentElement.setAttribute('data-phone-root', '');
  const onDone = vi.fn();
  mount(<LocalizationProvider><ShareIntakeSheet share={{
    text: null, files: [new File(['sample'], '样例文档.txt', { type: 'text/plain' })], failures: [],
  }} open onDone={onDone} onClosed={() => {}} /></LocalizationProvider>);
  await until('a share destination is shown', () => !!sheet('share-intake-sheet')?.querySelector('[data-pick-row]'));
  await until('share picker starts on the frame, not Close', () => document.activeElement === sheet('share-intake-sheet'));
  const title = sheet('share-intake-sheet')!.querySelector('h3')!;
  const close = title.previousElementSibling!;
  expect(close).toHaveAttribute('data-slot', 'icon-button');
  expect(getComputedStyle(title).textAlign).toBe('start');
  expect(title.getBoundingClientRect().left - close.getBoundingClientRect().right).toBeCloseTo(12, 1);
  const preview = sheet('share-intake-sheet')!.querySelector('.gg-si-preview')!;
  expect(preview.getBoundingClientRect().left - sheet('share-intake-sheet')!.getBoundingClientRect().left).toBeCloseTo(20, 1);
  expect(getComputedStyle(preview.querySelector('.gg-si-file')!).fontSize).toBe('12px');
  expect(getComputedStyle(preview.querySelector('.gg-si-file')!).lineHeight).toBe('16px');
  expect(getComputedStyle(close.querySelector('svg')!).width).toBe('18px');
  const row = page.elementLocator(sheet('share-intake-sheet')!.querySelector('[data-pick-row]')!);
  await expect.element(row).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
  expect(innerWidth).toBe(348);
  expect(innerHeight).toBe(694);
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: `__screenshots__/phone-2694-a/F66-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
  });
  const field = sheet('share-intake-sheet')!.querySelector<HTMLElement>('[data-slot="search-field"]')!;
  const search = page.elementLocator(field.querySelector('[data-slot="search-field-input"]')!);
  const fieldBox = field.getBoundingClientRect();
  const sheetBox = sheet('share-intake-sheet')!.getBoundingClientRect();
  expect(sheetBox.right - fieldBox.right).toBeCloseTo(fieldBox.left - sheetBox.left, 0);
  expect(field.querySelector('button')).toBeNull();
  await search.fill('missing conversation');
  const clear = page.elementLocator(field.querySelector('button')!);
  await clear.click();
  await expect.element(search).toHaveValue('');
  await expect.element(search).toHaveFocus();
  await expect.element(row).toBeVisible();
  expect(field.querySelector('button')).toBeNull();
  expect(onDone).not.toHaveBeenCalled();
});
