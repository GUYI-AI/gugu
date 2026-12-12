/**
 * Download and Save as sticker belong to a file: a right-click on the words of a message that carries files offers neither,
 * and on one picture or file of a send they act on that one. The toolbar's menu of a send without words acts on all its files.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { act } from 'react';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
// No account is signed in here: the pictures stay undrawn, and nobody asks which computer holds them.
vi.mock('@/lib/files/fileHost', async (original) => ({ ...(await original<object>()), unreadableHolder: async () => null }));
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }));
const { saved, downloadSendFiles } = vi.hoisted(() => {
  const saved: string[][] = [];
  return { saved, downloadSendFiles: async (rows: readonly { id: string }[]) => { saved.push(rows.map(row => row.id)); } };
});
vi.mock('@/components/chat/messageAlbumDownload', () => ({ downloadSendFiles }));
const { MessageBubble } = await import('@/components/chat/MessageBubble');
const { MessageAlbumContext } = await import('@/components/chat/MessageAlbumContext');

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => { harness?.cleanup(); saved.length = 0; });

const CAPTION = 'Harbor notes for the trip';
const file = (id: string, caption?: string) => message({ id, content_type: 'attachment', file_item_id: `item-${id}`, content: attachmentEnvelope(`${id}.html`, 1234, 'text/html', caption) });
const picture = (id: string, caption?: string) => message({ id, content_type: 'attachment', file_item_id: `item-${id}`, content: attachmentEnvelope(`${id}.png`, 1234, 'image/png', caption) });
const item = (key: string) => document.querySelector<HTMLElement>(`[data-testid="message-action-${key}"]`);

async function rightClick(rows: MessageItem[], on: string) {
  await page.viewport(900, 700);
  harness = createReactHarness();
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = 'position:fixed;left:0;top:40px;width:800px';
  await renderWithAppProviders(harness, <MessageAlbumContext.Provider value={rows.length > 1 ? new Map([[rows[0]!.id, rows]]) : new Map()}>
    <MessageBubble msg={rows[0]!} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageAlbumContext.Provider>);
  const target = () => harness.container.querySelector<HTMLElement>(on);
  await until('the pressed part is drawn', () => !!target());
  const at = target()!.getBoundingClientRect();
  const press = { bubbles: true, cancelable: true, button: 2, clientX: at.left + 4, clientY: at.top + at.height / 2 };
  await act(async () => {
    target()!.dispatchEvent(new PointerEvent('pointerdown', press));
    target()!.dispatchEvent(new MouseEvent('contextmenu', press));
  });
  await until('menu opens', () => !!document.querySelector('[data-testid="message-action-menu"]'));
  expect(item('reply'), 'the menu is the real one').not.toBeNull();
}

it.each([
  ['a file', [file('notes', CAPTION)]],
  ['a picture', [picture('cat', CAPTION)]],
  ['several files', [picture('first'), file('last', CAPTION)]],
])('the words under %s offer neither Download nor Save as sticker', async (_, rows) => {
  await rightClick(rows, '.gg-md');
  expect(item('download')).toBeNull();
  expect(item('saveSticker')).toBeNull();
});

it.each([
  ['a file with words', [file('notes', CAPTION)], '.gg-file-row', 'notes'],
  ['the first picture of a send', [picture('first'), picture('second'), file('last', CAPTION)], '[data-message-file="first"]', 'first'],
  ['the second picture of a send', [picture('first'), picture('second'), file('last', CAPTION)], '[data-message-file="second"]', 'second'],
  ['the file of a send', [picture('first'), picture('second'), file('last', CAPTION)], '.gg-file-row', 'last'],
])('a right-click on %s downloads that one', async (_, rows, on, id) => {
  await rightClick(rows, on);
  await act(async () => { item('download')!.click(); });
  expect(saved).toEqual([[id]]);
});

it('the toolbar menu of a send without words downloads all its files', async () => {
  const rows = [picture('first'), picture('second')];
  await page.viewport(900, 700);
  harness = createReactHarness();
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = 'position:fixed;left:0;top:40px;width:800px';
  await renderWithAppProviders(harness, <MessageAlbumContext.Provider value={new Map([[rows[0]!.id, rows]])}>
    <MessageBubble msg={rows[0]!} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageAlbumContext.Provider>);
  await userEvent.hover(page.getByTestId('message-bubble-action-target'));
  const more = () => document.querySelector<HTMLElement>('[data-testid="message-hover-actions"] [data-action="more"]');
  await until('toolbar shows', () => !!more());
  await act(async () => { more()!.click(); });
  await until('menu opens', () => !!item('download'));
  await act(async () => { item('download')!.click(); });
  expect(saved).toEqual([['first', 'second']]);
});
