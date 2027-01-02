import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { attachmentEnvelope, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { MessageBubble } from '@/components/chat/MessageBubble';
import { MessageAlbumContext } from '@/components/chat/MessageAlbumContext';
import { platform } from '@/platform';
import { applyLocalePreference } from '@/i18n/runtime';
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/i18n/registerMessagingCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/mobile/phone-shell.css';

const media = vi.hoisted(() => ({ bytes: vi.fn(), thumb: '', confirmDelete: vi.fn() }));
vi.mock('@/lib/confirmDanger', async original => ({ ...await original<object>(), confirmDanger: media.confirmDelete }));
vi.mock('@/lib/attachmentBytes', async original => ({
  ...await original<object>(),
  attachmentBytes: media.bytes,
  useAttachmentObjectUrl: () => ({ status: 'ready', objectUrl: media.thumb, retry() {} }),
}));
vi.mock('@/lib/messages/messageStar', async original => ({
  ...await original<object>(), useMessageStarred: () => false,
}));
vi.mock('@/lib/files/fileHost', async original => ({ ...await original<object>(), unreadableHolder: async () => null }));
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }));

const CAPTION = 'Harbor notes for the trip';
const image = (id: string, caption?: string, ext = 'png') => message({
  id, content_type: 'attachment', file_item_id: `item-${id}`, content: attachmentEnvelope(`harbor.${ext}`, 1234, ext === 'png' ? 'image/png' : 'image/jpeg', caption),
});
const documentFile = () => message({
  id: 'file', content_type: 'attachment', file_item_id: 'item-file', content: attachmentEnvelope('Harbor itinerary.pdf', 4567, 'application/pdf', CAPTION),
});
const reply = vi.fn(), forward = vi.fn(), remove = vi.fn();
const png = async (width: number, type = 'image/png') => {
  const canvas = new OffscreenCanvas(width, Math.round(width * .54));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#b7d8df'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#5693a8'; ctx.fillRect(0, canvas.height / 2, canvas.width, canvas.height);
  ctx.fillStyle = '#e5b879'; ctx.fillRect(canvas.width * .65, canvas.height * .15, canvas.width * .12, canvas.height * .18);
  return canvas.convertToBlob({ type });
};
let harness: ReturnType<typeof createReactHarness> | undefined;
let thumbUrl = '';
afterEach(() => {
  harness?.cleanup();
  harness = undefined;
  document.documentElement.removeAttribute('data-phone-shell');
  delete document.documentElement.dataset.theme;
  URL.revokeObjectURL(thumbUrl);
  media.bytes.mockReset(); media.confirmDelete.mockReset();
  reply.mockClear(); forward.mockClear(); remove.mockClear();
});

async function mount(rows: MessageItem[], phone = false, theme: 'light' | 'dark' = 'light', laneB = false) {
  await page.viewport(laneB ? 348 : phone ? 390 : 1440, laneB ? 694 : phone ? 844 : 900);
  applyLocalePreference(laneB ? 'zh-CN' : 'en-US', false);
  document.documentElement.dataset.theme = theme;
  document.documentElement.toggleAttribute('data-phone-shell', phone);
  media.thumb = thumbUrl = URL.createObjectURL(await png(100));
  harness = createReactHarness();
  harness.container.className = `gugu-skin em${theme}`;
  harness.container.style.cssText = `position:fixed;inset:0;background:var(--page);padding:${phone ? '120px 0' : '180px 264px'}`;
  await renderWithAppProviders(harness, <MessageAlbumContext.Provider value={rows.length > 1 ? new Map([[rows[0]!.id, rows]]) : new Map()}>
    <div style={{ containerType: 'inline-size' }}>
      <MessageBubble msg={rows[0]!} isGroup compactMobile={phone} onReaction={() => {}} onQuote={reply}
        onForward={forward} onDelete={remove} onOpenTopic={() => {}} onEnterSelectMode={() => {}} />
    </div>
  </MessageAlbumContext.Provider>, { auth: { avatarUrl: '' } });
  return harness.container;
}

const menu = () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]');
const action = (key: string) => page.getByTestId(`message-action-${key}`);
const order = () => [...menu()!.querySelectorAll<HTMLElement>('[data-testid^="message-action-"]')].map(row => row.dataset.testid!.slice(15));
const LIST = ['reply', 'forward', 'copy', 'download', 'saveSticker'];

async function at(target: HTMLElement | null, phone = false) {
  expect(target, 'the real press target is mounted').not.toBeNull();
  await until('press target is painted at its final size', () => {
    const box = target!.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && (!(target instanceof HTMLImageElement) || target.naturalWidth > 0);
  });
  const rect = target!.getBoundingClientRect();
  let x = rect.left + Math.min(36, rect.width / 2), y = rect.top + rect.height / 2;
  const hit = document.elementFromPoint(x, y);
  const object = '[data-message-file], [data-message-words]';
  expect(target!.contains(hit) || !!target!.closest(object) && target!.closest(object) === hit?.closest(object),
    'press lands on the actual attachment or text').toBe(true);
  for (let frame: Window = window; frame.frameElement; frame = frame.parent) {
    const child = frame.frameElement as HTMLElement, box = child.getBoundingClientRect(), scale = box.width / child.offsetWidth;
    x = box.left + (child.clientLeft + x) * scale;
    y = box.top + (child.clientTop + y) * scale;
  }
  const session = cdp() as unknown as { send: (name: string, input: object) => Promise<unknown> };
  if (phone) {
    await act(async () => { await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); });
    try { await until('touch timer opens the real phone menu', () => !!menu()); }
    finally { await act(async () => { await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }); }
  } else {
    await act(async () => {
      await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
      await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 });
    });
    await until('real context menu opens', () => !!menu());
  }
}

it('shows only the five photo actions in the requested order', async () => {
  const host = await mount([image('image', CAPTION)]);
  await until('photo drawn', () => (host.querySelector<HTMLImageElement>('img[alt="harbor.png"]')?.naturalWidth ?? 0) > 0);
  await at(host.querySelector('img[alt="harbor.png"]'));
  expect(order()).toEqual(LIST);
});

it('copies only the pressed album photo’s PNG bytes, not the caption or another tile', async () => {
  const full = await png(224);
  media.bytes.mockImplementation(async (source: AttachmentSource) =>
    source.kind === 'item' && source.itemId === 'item-second' ? { status: 'ready', blob: full } : { status: 'gone' });
  const write = vi.spyOn(platform, 'writeClipboardImage').mockResolvedValue(undefined);
  const text = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(undefined);
  const host = await mount([image('first'), image('second', CAPTION)]);
  const target = () => host.querySelector<HTMLElement>('[data-message-file="second"] img');
  await until('second photo drawn', () => !!target());
  await at(target());
  await action('copy').click();
  await until('clipboard adapter was called', () => !!(write.mock.calls.length + text.mock.calls.length));
  expect(text).not.toHaveBeenCalled();
  expect(media.bytes).toHaveBeenCalledExactlyOnceWith({ kind: 'item', itemId: 'item-second' }, 'full');
  expect(write).toHaveBeenCalledOnce();
  const [copied] = write.mock.calls[0]!;
  expect(copied.type).toBe('image/png');
  expect(await copied.arrayBuffer()).toEqual(await full.arrayBuffer());
});

it('converts a pressed JPEG original to a PNG clipboard image without shrinking to its thumbnail', async () => {
  const full = await png(224, 'image/jpeg');
  expect(full.type).toBe('image/jpeg');
  media.bytes.mockResolvedValue({ status: 'ready', blob: full });
  const write = vi.spyOn(platform, 'writeClipboardImage').mockResolvedValue(undefined);
  const text = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(undefined);
  const host = await mount([image('image', CAPTION, 'jpg')]);
  await at(host.querySelector('img[alt="harbor.jpg"]'));
  await action('copy').click();
  await until('clipboard adapter was called', () => !!(write.mock.calls.length + text.mock.calls.length));
  expect(text).not.toHaveBeenCalled();
  const [copied] = write.mock.calls[0]!;
  expect(copied.type).toBe('image/png');
  const bitmap = await createImageBitmap(copied);
  try { expect([bitmap.width, bitmap.height]).toEqual([224, 121]); }
  finally { bitmap.close(); }
});

it('shows only reply, forward, and download on a desktop file', async () => {
  const host = await mount([documentFile()]);
  await until('file card drawn', () => !!host.querySelector('.gg-file-row'));
  await at(host.querySelector('.gg-file-row'));
  expect(order()).toEqual(['reply', 'forward', 'download']);
});

it('preserves a full text context menu with Favorite and Delete', async () => {
  const host = await mount([message({ content: CAPTION })]);
  await at(host.querySelector('.gg-md p'));
  expect(order()).toEqual(['reply', 'copy', 'forward', 'star', 'openTopic', 'more']);
  await userEvent.hover(action('more'));
  await expect.element(action('select')).toBeVisible();
  await expect.element(action('delete')).toBeVisible();
});

async function toolbarMenu(host: HTMLElement) {
  await userEvent.hover(page.getByTestId('message-bubble-action-target'));
  expect(host.querySelector('[data-testid="message-hover-actions"] [data-action="more"]')).not.toBeNull();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await until('real overflow menu opens', () => !!menu());
  return order();
}

const MESSAGE = ['reply', 'copy', 'forward', 'star', 'openTopic', 'more'];

it.each([
  ['captioned', CAPTION, '.gg-md p', MESSAGE],
  ['wordless', undefined, 'img[alt="harbor.png"]', LIST],
] as const)('the toolbar overflow of a %s picture is the message menu', async (_kind, caption, on, pressed) => {
  const host = await mount([image('image', caption)]);
  await until('photo drawn', () => (host.querySelector<HTMLImageElement>('img[alt="harbor.png"]')?.naturalWidth ?? 0) > 0);
  await at(host.querySelector<HTMLElement>(on));
  expect(order()).toEqual(pressed);
  await userEvent.keyboard('{Escape}');
  await until('context menu closes', () => !menu());
  expect(await toolbarMenu(host)).toEqual(MESSAGE);
});

it('matches F34 for a captioned two-photo message and draws the quick reactions as the catalog and the chips do', async () => {
  const host = await mount([image('first', CAPTION), image('second')], true, 'light', true);
  const photos = () => host.querySelectorAll<HTMLImageElement>('img[alt="harbor.png"]');
  await until('the signed album has two photos', () => photos().length === 2 && [...photos()].every(photo => photo.naturalWidth > 0));
  await at(photos()[1]!, true);
  expect(order()).toEqual(LIST);
  const cells = LIST.map(key => action(key).element() as HTMLElement);
  expect(new Set(cells.map(cell => cell.offsetTop)).size).toBe(1);
  for (const cell of cells) {
    const icon = cell.querySelector('svg')!;
    expect(getComputedStyle(icon).width).toBe('22px');
    expect(getComputedStyle(icon).color).toBe(getComputedStyle(cell).color);
  }
  const strip = () => document.querySelector('.gg-phone-menu-reactions');
  await until('the real quick reactions are present', () => strip()?.querySelectorAll('[data-fluent-still]').length === 6);
});

it.each([
  // The phone draws cells: the remaining actions wait behind 更多.
  ['captioned', CAPTION, LIST], ['image-only', undefined, [...LIST, 'star', 'openTopic', 'more']],
] as const)('long-presses the %s phone photo with the correct action list', async (_kind, caption, expected) => {
  const host = await mount([image('image', caption)], true);
  const target = () => host.querySelector<HTMLElement>('img[alt="harbor.png"]');
  await until('phone photo drawn', () => !!target());
  await at(target(), true);
  expect(order()).toEqual(expected);
  if (caption) {
    const blob = await png(160);
    media.bytes.mockResolvedValue({ status: 'ready', blob });
    const write = vi.spyOn(platform, 'writeClipboardImage').mockResolvedValue(undefined);
    const text = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(undefined);
    await action('copy').click();
    await until('the phone used the clipboard adapter', () => !!(text.mock.calls.length + write.mock.calls.length));
    expect(write).toHaveBeenCalledExactlyOnceWith(blob);
    expect(text).not.toHaveBeenCalled();
  } else {
    let accept!: (choice: boolean) => void;
    media.confirmDelete.mockReturnValue(new Promise(resolve => { accept = resolve; }));
    await action('more').click();
    await until('the More grid opens', () => order().includes('delete'));
    const keys = ['more-back', 'select', 'report', 'delete'];
    expect(order()).toEqual(keys);
    const cells = keys.map(key => action(key).element() as HTMLElement);
    expect(new Set(cells.map(cell => cell.offsetTop)).size).toBe(1);
    await until('the grid is in place', () => menu()!.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
    for (const [index, cell] of cells.entries()) {
      const rect = cell.getBoundingClientRect();
      if (index) expect(rect.left).toBeGreaterThanOrEqual(cells[index - 1]!.getBoundingClientRect().right);
      expect(cell.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)), keys[index]).toBe(true);
    }
    await action('more-back').click();
    await until('the original photo actions return', () => order().includes('more'));
    expect(order()).toEqual(expected);
    await action('more').click();
    await action('delete').click();
    expect(media.confirmDelete).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    accept(true);
    await until('the fixture was deleted only after confirmation', () => remove.mock.calls.length === 1);
    expect(remove).toHaveBeenCalledExactlyOnceWith('image');
  }
});

const capture = import.meta.env.VITE_CONTEXT_MENU_CAPTURE;
if (capture) for (const theme of ['light','dark'] as const) for (const phone of [false,true]) {
  it(`capture ${phone ? 'phone' : 'desktop'} ${theme} photograph menu`, async () => {
    const host = await mount([image('image', CAPTION)], phone, theme);
    const target = () => host.querySelector<HTMLElement>('img[alt="harbor.png"]');
    await until('photo drawn for capture', () => !!target());
    await at(target(), phone);
    await page.screenshot({ path: `../../../../../../../test-results/context-menu/${capture}-${phone ? 'phone' : 'desktop'}-${theme}.png`, animations: 'disabled' });
  });
}

if (import.meta.env.VITE_PHONE_2694_B_CAPTURE) {
  it('Lane B F34: captures the real photo long-press actions in the phone viewport', async () => {
    const host = await mount([image('sample-photo', '这是用于核对附件操作的样图。')], true, 'light', true);
    const target = () => host.querySelector<HTMLElement>('img[alt="harbor.png"]');
    await until('synthetic photo drawn for capture', () => !!target());
    await at(target(), true);
    expect(order()).toEqual(LIST);
    expect([window.innerWidth, window.innerHeight]).toEqual([348, 694]);
    await page.screenshot({ path: '__screenshots__/phone-2694-b/F34-348x694.png', animations: 'disabled' });
  });
}
