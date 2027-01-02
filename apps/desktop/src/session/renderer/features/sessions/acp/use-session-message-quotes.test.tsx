// @vitest-environment jsdom
import { act, useEffect, useMemo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@gugu/session-chat-ui';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { RENDERER_MESSAGE_MENU_OPEN, type RendererMessageMenu } from '@/lib/contentContextMenu';
import { platform } from '@/platform';
import { useSessionMessageQuotes } from './use-session-message-quotes';
import { getSessionQuote, setSessionQuote } from './session-quote-draft';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { revealPathWithFailureToast } from '@renderer/lib/local-file-actions';

const chatFile = vi.hoisted(() => ({ download: vi.fn(async () => {}), read: vi.fn(), copy: vi.fn(async () => {}) }));
vi.mock('@/lib/attachmentBytes', async original => ({ ...(await original<object>()), downloadAttachment: chatFile.download, attachmentBytes: chatFile.read }));
vi.mock('@/lib/imageClipboard', () => ({ canWriteImageToClipboard: () => true, writeImageBlobToClipboard: chatFile.copy }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
// No task page is loaded here: links are read without a working copy (absolute paths), on the real machine routing.
vi.mock('../stores/session-selectors', async original => ({ ...(await original<object>()), getSessionPageStore: () => undefined }));
vi.mock('@renderer/lib/machine-paths', () => ({ homeDirectory: { name: 'homeDirectory', key: () => null, peekValue: () => '/Users/me' } }));
vi.mock('@renderer/lib/local-file-actions', async original => ({ ...(await original<object>()), revealPathWithFailureToast: vi.fn(async () => {}), openPathWithFailureToast: vi.fn(async () => {}) }));
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>();
  return { ...actual, platform: { ...actual.platform, kind: 'electron', writeClipboardText: vi.fn(async () => {}) } };
});

type Store = NonNullable<Parameters<typeof useSessionMessageQuotes>[0]>;
type Actions = Parameters<typeof useSessionMessageQuotes>[2];
type Target = Parameters<ReturnType<typeof useSessionMessageQuotes>['onMessageTextMount']>[0];

const file = { itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'notes.txt' };
// The person's words with a folder file linked after them (`fileLinkLines`).
const message: ChatMessage = { kind: 'message', id: 'source-item', role: 'user', text: `Original message\n\n[notes.txt](gugu-file://${file.itemId})` };
const editorMethods: Pick<PromptEditorRef, 'focus'> = { focus: vi.fn() };
function store(sessionId: string, projectId = 'project-here'): Store {
  return { projectId, sessionId, setDraftText: vi.fn(), chatState: { transcript: { state: { committedTurns: [] } } } };
}
const menus: RendererMessageMenu[] = [];
const capture = (event: Event) => { if (event instanceof CustomEvent) menus.push(event.detail); };
const stores: Store[] = [];
let host: HTMLDivElement;
let bubble: HTMLDivElement;
let root: Root;
let target: Target;

function Probe({ current, actions }: { current: Store; actions: Actions }) {
  const editor = useMemo(() => ({ current: editorMethods as PromptEditorRef }), []);
  const { onMessageTextMount } = useSessionMessageQuotes(current, editor, actions);
  useEffect(() => onMessageTextMount(target), [onMessageTextMount]);
  return null;
}

async function mount(current: Store, actions: Actions = {}) {
  if (!stores.includes(current)) stores.push(current);
  await act(async () => root.render(<Probe current={current} actions={actions} />));
}

function contextMenu(element: HTMLElement = bubble): RendererMessageMenu {
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 24 }));
  const menu = menus.at(-1);
  if (!menu) throw new Error('Expected a message menu');
  return menu;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  menus.length = 0;
  host = document.createElement('div');
  bubble = document.createElement('div');
  bubble.textContent = message.text;
  document.body.append(host, bubble);
  root = createRoot(host);
  target = { root: bubble, itemId: message.id, message: () => message, sender: () => 'Person' };
  window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
});

afterEach(async () => {
  await act(async () => root.unmount());
  window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, capture);
  for (const current of stores.splice(0)) setSessionQuote(current, null);
  document.getSelection()?.removeAllRanges();
  host.remove();
  bubble.remove();
  vi.unstubAllGlobals();
});

it('quotes a whole message with its folder file and leaves existing draft text to the editor', async () => {
  const current = store('task');
  const onEdit = vi.fn();
  await mount(current, { canEdit: () => true, onEdit });

  const menu = contextMenu();
  expect(menu).toMatchObject({ content: message.text, about: 'message', x: 12, y: 24 });
  menu.onQuoteToComposer?.();
  menu.onEditMessage?.();

  expect(getSessionQuote(current)).toMatchObject({
    source: { kind: 'session', sessionId: 'task', itemId: message.id },
    sender: 'Person', text: 'Original message',
    files: [{ fileName: file.name, source: { kind: 'item', itemId: file.itemId } }],
  });
  expect(current.setDraftText).not.toHaveBeenCalled();
  expect(editorMethods.focus).toHaveBeenCalledExactlyOnceWith('end');
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(message.id);
});

it('quotes a desktop selection without attaching the rest of the message', async () => {
  const current = store('task');
  await mount(current);
  const range = document.createRange();
  const selection = document.getSelection();
  range.setStart(bubble.firstChild!, 0);
  range.setEnd(bubble.firstChild!, 8);
  selection?.addRange(range);

  const menu = contextMenu();
  expect(menu).toMatchObject({ content: 'Original', about: 'selection' });
  expect(menu.onCommentSelection).toBeTypeOf('function');
  menu.onQuoteToComposer?.();

  const quote = getSessionQuote(current);
  expect(quote).toMatchObject({ selections: [{ text: 'Original', sender: 'Person', anchor: { start: 0, raw: 'Original' } }] });
  expect(quote).not.toHaveProperty('files');
});

it('discards a menu from the previous task and drops its listeners on unmount', async () => {
  const first = store('first');
  const second = store('second');
  await mount(first);
  const stale = contextMenu();
  await mount(second);
  stale.onCopy?.();
  stale.onQuoteToComposer?.();
  expect(platform.writeClipboardText).not.toHaveBeenCalled();
  expect(getSessionQuote(first)).toBeNull();
  expect(getSessionQuote(second)).toBeNull();

  contextMenu().onQuoteToComposer?.();
  expect(getSessionQuote(second)).toMatchObject({ source: { sessionId: 'second' } });
  await act(async () => root.render(null));
  const count = menus.length;
  bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  expect(menus).toHaveLength(count);
});

// @@@link-menu: a file a task names by its path is offered to this computer's Finder and default app only when the task
// runs here and the file is inside home (the main process refuses the rest); its copy row copies the path it read.
it('offers Finder for a linked file only when its task runs on this computer', async () => {
  const link = (href: string) => {
    const anchor = document.createElement('a');
    anchor.setAttribute('href', href);
    anchor.textContent = 'clip.mp4';
    bubble.append(anchor);
    return anchor;
  };
  const revealOf = (menu: ReturnType<typeof contextMenu>) => menu.fileSource?.kind === 'local' ? menu.fileSource.reveal : undefined;
  machineRegistry.claimLocal(['project-here']);
  await mount(store('here'));
  const local = contextMenu(link('/Users/me/clip.mp4'));
  // A link pressed is the link: its own rows only, not the words the press selected (@@@menu-target).
  expect(local).toMatchObject({ about: 'link', linkKind: 'path' });
  expect(local.onOpenLinkSystem).toBeUndefined();
  revealOf(local)?.();
  expect(revealPathWithFailureToast).toHaveBeenCalledWith('/Users/me/clip.mp4');
  local.onCopyLink?.();
  expect(platform.writeClipboardText).toHaveBeenLastCalledWith('/Users/me/clip.mp4');
  expect(contextMenu(link('https://example.com/a'))).toMatchObject({ linkKind: 'web', onOpenLinkSystem: expect.any(Function) });

  // `~/` is this computer's home, not a folder named `~` in the working copy.
  const tilde = contextMenu(link('~/clip.mp4'));
  tilde.onCopyLink?.();
  expect(platform.writeClipboardText).toHaveBeenLastCalledWith('/Users/me/clip.mp4');
  expect(revealOf(tilde)).toBeTypeOf('function');
  // Outside home the main process refuses both: no rows that can only fail.
  const outside = contextMenu(link('/srv/clip.mp4'));
  expect(outside).toMatchObject({ linkKind: 'path', onCopyLink: expect.any(Function) });
  expect(outside.fileSource).toBeUndefined();

  // A project nobody has claimed yet is not this computer's.
  await mount(store('unknown', 'project-unclaimed'));
  expect(contextMenu(link('/Users/me/clip.mp4')).fileSource).toBeUndefined();

  machineRegistry.register('device-elsewhere', ['project-elsewhere']);
  await mount(store('there', 'project-elsewhere'));
  const remote = contextMenu(link('/Users/me/clip.mp4'));
  expect(remote).toMatchObject({ about: 'link', linkKind: 'path', onCopyLink: expect.any(Function) });
  expect(remote.fileSource).toBeUndefined();
  machineRegistry.forgetMachine('device-elsewhere');
});

// @@@message-menu-file: a task's own attachment, on the strip above its bubble, has its bytes' rows: no Open (a click opens
// it), no Quote or Forward (they carry the message's words, not its upload).
it.each([
  { id: 'attachment-1', name: 'photo.png' },
  // Its name is the label its author wrote: its type is its path's, or the picture its strip draws.
  { id: 'path:/Users/me/photo.png', name: 'photo' },
  { id: 'attachment-2', name: 'Image 1' },
])("offers a task attachment's file rows from the strip above the bubble: $name", async ({ id, name }) => {
  const strip = document.createElement('div');
  const chip = document.createElement('button');
  chip.dataset.messageFile = id;
  strip.append(chip);
  document.body.append(strip);
  const withFile: ChatMessage = { ...message, attachments: [{ id, name, kind: 'image' }] };
  target = { ...target, files: strip, message: () => withFile, commands: () => ({ resolveAttachment: async () => 'data:image/png;base64,AA==' }) };
  await mount(store('files'));
  const menu = contextMenu(chip);
  expect(menu).toMatchObject({ about: 'image', onDownload: expect.any(Function), onCopy: expect.any(Function) });
  expect(menu.onQuoteToComposer).toBeUndefined();
  expect(menu.onForward).toBeUndefined();
  strip.remove();
});

it("offers a task's uploaded document only its download, on a phone too: no copy of words it has none of", async () => {
  const strip = document.createElement('div');
  const chip = document.createElement('button');
  chip.dataset.messageFile = 'attachment-3';
  strip.append(chip);
  document.body.append(strip);
  const withFile: ChatMessage = { ...message, text: '', attachments: [{ id: 'attachment-3', name: 'notes.txt', kind: 'file' }] };
  target = { ...target, files: strip, message: () => withFile, commands: () => ({ resolveAttachment: async () => 'data:text/plain;base64,AA==' }) };
  await mount(store('files'), { phone: true });
  const menu = contextMenu(chip);
  expect(menu).toMatchObject({ onDownload: expect.any(Function) });
  expect(menu.onCopy).toBeUndefined();
  expect(menu.onQuoteToComposer).toBeUndefined();
  expect(menu.onForward).toBeUndefined();
  strip.remove();
});

// A file the person attached is a folder file their words link: the strip draws it under that link, and a row's read
// answers only a thumbnail for it (nothing at all for a file that is not a picture).
it.each([true, false])('downloads an attached file from the file itself, on a phone: %s', async phone => {
  const href = `gugu-file://${file.itemId}`;
  const strip = document.createElement('div');
  const chip = document.createElement('button');
  chip.dataset.messageFile = href;
  strip.append(chip);
  document.body.append(strip);
  const withFile: ChatMessage = { ...message, text: '', attachments: [{ id: href, href, name: 'talk.mp4', kind: 'file' }] };
  const resolveAttachment = vi.fn(async () => null);
  target = { ...target, files: strip, message: () => withFile, commands: () => ({ resolveAttachment }) };
  await mount(store('files'), { phone });
  const menu = contextMenu(chip);
  expect(menu.onCopy).toBeUndefined();
  menu.onDownload!();
  expect(chatFile.download).toHaveBeenCalledExactlyOnceWith({ kind: 'item', itemId: file.itemId }, 'talk.mp4');
  expect(resolveAttachment).not.toHaveBeenCalled();
  strip.remove();
});

it('copies an attached picture as the file itself, not the row\'s thumbnail', async () => {
  const href = `gugu-file://${file.itemId}`;
  const original = new Blob(['original'], { type: 'image/png' });
  chatFile.read.mockResolvedValue({ status: 'ready', blob: original });
  const strip = document.createElement('div');
  const chip = document.createElement('button');
  chip.dataset.messageFile = href;
  strip.append(chip);
  document.body.append(strip);
  const withFile: ChatMessage = { ...message, text: '', attachments: [{ id: href, href, name: 'photo.png', kind: 'image' }] };
  target = { ...target, files: strip, message: () => withFile, commands: () => ({ resolveAttachment: async () => 'data:image/png;base64,AA==' }) };
  await mount(store('files'));
  contextMenu(chip).onCopy!();
  await vi.waitFor(() => expect(chatFile.copy).toHaveBeenCalledExactlyOnceWith(original));
  expect(chatFile.read).toHaveBeenCalledWith({ kind: 'item', itemId: file.itemId }, 'full');
  strip.remove();
});
