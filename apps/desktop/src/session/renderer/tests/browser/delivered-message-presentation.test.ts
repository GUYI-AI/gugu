import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext, createChatState, createChatView, type TranscriptTurn } from '@gugu/session-chat-ui';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { followRendererSession } from '@/lib/replica';
import { registerImageViewerHost, type ImageViewerRequest } from '@/lib/imageViewer';
import { connectDeliveredMessagePresentation, openTranscriptImage, resolveDeliveredAttachment } from '@renderer/lib/chat/delivered-message-presentation';
import { folderPictureSize } from '@/components/markdown/pictureBox';
import { adoptSentFile, forgetSentFiles, holdSentFile, sentFileCopy } from '@/lib/sentFileCopies';
import { nativeChatAppearance } from '@renderer/lib/chat/native-chat-appearance.css';

const files = vi.hoisted(() => ({ resolve: vi.fn(), metadata: (_id: string): Promise<unknown> => Promise.reject(new Error('no record read expected')) }));
vi.mock('@/lib/fileAccess', async original => ({
  ...await original<object>(),
  fileMetadata: (itemId: string) => files.metadata(itemId),
  resolveFile: files.resolve, fileReader: () => ({ accountId: 'test' }), fileReadSignal: () => new AbortController().signal,
}));

const id = '11111111-2222-4333-8444-555555555555';
const raw = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${id}`, at: '', chat: 'chat', chatKind: 'dm',
  content: 'Look at this\n[Folder file gugu-file://proof — instructions]\n[Image attached at local path: /private/agent/image.png]' });
const turn: TranscriptTurn = { id: 'turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
  { kind: 'message', id: 'input', seq: 0, role: 'user', text: raw },
] };
const source = (kind: 'image' | 'file'): MessageItem => ({ id, content_type: 'attachment', retracted_at: null,
  content: `[附件] original.${kind === 'image' ? 'png' : 'txt'} (${kind === 'image' ? 'image/png' : 'text/plain'})\n[Size] 1\n[Kind] ${kind}\n[Caption]\nLook at this`,
  file_item_id: 'proof' } as MessageItem);
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; });

it.each(['image', 'file'] as const)('updates a mounted transcript from the authorized original %s after its message arrives', async kind => {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = nativeChatAppearance;
  host.style.cssText = 'position:fixed;top:45px;left:0;width:640px;height:500px';
  document.body.append(host);
  let finish: (message: MessageItem) => void = () => {};
  const load = vi.fn(() => new Promise<MessageItem>(resolve => { finish = resolve; }));
  const stop = connectDeliveredMessagePresentation(state, load, vi.fn());
  const open = vi.fn(), viewAttachment = vi.fn();
  const view = createChatView({ context, state, parent: host, commands: {
    resolveAttachment: async () => 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=', onOpenLink: open, onViewAttachment: viewAttachment,
  } });
  dispose = () => { stop(); view.dispose(); state.dispose(); context.dispose(); host.remove(); };
  state.transcript.history.seed([turn]);
  await expect.poll(() => load.mock.calls.length).toBe(1);
  expect(load).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  expect(host.textContent).not.toContain('/private/agent');
  finish(source(kind));
  await expect.poll(() => host.querySelector('[data-attachment-chip]')?.getAttribute('data-kind')).toBe(kind);
  expect(host.textContent).toContain('Look at this');
  expect(host.textContent).not.toContain('Folder file');
  expect(host.textContent).not.toContain('/private/agent');
  if (kind === 'image') await expect.poll(() => host.querySelector('[data-attachment-chip] img')).not.toBeNull();
  host.querySelector<HTMLButtonElement>('[data-attachment-chip]')!.click();
  // A picture opens in the viewer over this conversation, by its message; a file that is not a picture opens where it lives.
  if (kind === 'image') {
    expect(viewAttachment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attachment: expect.objectContaining({ id: `gugu-message-file://${id}`, href: 'gugu-file://proof' }),
      thumb: host.querySelector('[data-attachment-chip] img') }));
    expect(open).not.toHaveBeenCalled();
  } else expect(open).toHaveBeenCalledWith('gugu-file://proof');
  expect(state.transcript.history.get()[0].items[0]).toMatchObject({ text: raw });
});

it('does not replace an unavailable source with transport paths or update a disposed host', async () => {
  const context = createChatContext({ locale: () => 'en-US' }), state = createChatState(context);
  let finish: (message: MessageItem | null) => void = () => {};
  const load = vi.fn(() => new Promise<MessageItem | null>(resolve => { finish = resolve; }));
  const stop = connectDeliveredMessagePresentation(state, load, vi.fn());
  dispose = () => { stop(); state.dispose(); context.dispose(); };
  state.transcript.history.seed([turn]);
  await expect.poll(() => load.mock.calls.length).toBe(1);
  stop();
  finish(null);
  await Promise.resolve();
  expect(state.session.state.deliveredMessage(id)).toBeUndefined();
  const next = connectDeliveredMessagePresentation(state, load, vi.fn());
  await expect.poll(() => load.mock.calls.length).toBe(2);
  next();
  finish(source('image'));
  await Promise.resolve();
  expect(state.session.state.deliveredMessage(id)).toBeUndefined();
});

it('reads a queued attachment delivery at once and never draws its stored file lines as words', async () => {
  const queuedId = '22222222-3333-4444-8555-666666666666';
  const content = '[附件] 31531f626a2e9c4b8d7f0a1e2b3c4d5e.jpg (image/jpeg)\n[Size] 1352897\n[Kind] image\n[Caption]\n400g to 500ml?';
  const text = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${queuedId}`, at: '', chat: 'chat', chatKind: 'group',
    content: `${content}\n[Not on this computer. To read or change it: download_file {file: "gugu-file://33333333-4444-4555-8666-777777777777"}]` });
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = nativeChatAppearance;
  host.style.cssText = 'position:fixed;top:45px;left:0;width:640px;height:500px';
  document.body.append(host);
  const load = vi.fn(() => new Promise<MessageItem>(() => {}));
  const stop = connectDeliveredMessagePresentation(state, load, vi.fn());
  const view = createChatView({ context, state, parent: host, commands: {} });
  dispose = () => { stop(); view.dispose(); state.dispose(); context.dispose(); host.remove(); };
  state.session.setPendingMessages([{ id: queuedId, text, received: true, held: true, delivery: { state: 'receiving' } }]);
  await expect.poll(() => load.mock.calls.length).toBe(1);
  expect(load).toHaveBeenCalledWith(queuedId, expect.any(AbortSignal));
  await expect.poll(() => host.textContent).toContain('400g to 500ml?');
  expect(host.textContent).not.toContain('[附件]');
  expect(host.textContent).not.toContain('31531f626a2');
  expect(host.textContent).not.toContain('[Size]');
});

it("does not take a folder file for the bytes this device sent, by its item alone", () => {
  const itemId = '33333333-4444-4555-8666-777777777777';
  // Sent from here and delivered: the copy stands for the file only at the revision it was sent as. A transcript link
  // names the folder file as it is now (it may have been written over since), so it is read as the chat reads it.
  holdSentFile('sent-picture', new File(['png'], 'shot.png', { type: 'image/png' }), 'blob:sending-preview');
  adoptSentFile('sent-picture', { id: 'sent-picture', content_type: 'attachment', retracted_at: null,
    content: '[附件] shot.png (image/png)\n[Size] 3\n[Kind] image', file_item_id: itemId } as MessageItem, 'a'.repeat(64));
  try {
    expect(sentFileCopy({ kind: 'item', itemId }, 'a'.repeat(64))).not.toBeNull();
    expect(sentFileCopy({ kind: 'item', itemId })).toBeNull();
    expect(sentFileCopy({ kind: 'item', itemId }, 'b'.repeat(64))).toBeNull();
  } finally { forgetSentFiles(); }
});

it.each(['stored', 'receipt', 'cold'] as const)('keeps the picture and following row in place as metadata arrives (%s)', async source => {
  const storedSize = source !== 'cold';
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;width:640px;height:640px';
  const file = { itemId: id, name: 'portrait.png', mimeType: 'image/png', sizeBytes: 3200, imageDimensions: { width: 300, height: 1200 } };
  const first = { kind: 'message' as const, id: 'portrait', seq: 0, role: 'user' as const, text: source === 'stored' ? 'Portrait caption' : 'Portrait caption\n\n[portrait.png](gugu-file://' + id + ')', ...(source === 'stored' ? { files: [file] } : source === 'receipt' ? { _meta: { guguFilePictureSizes: { [id]: file.imageDimensions } } } : {}) };
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  const metadata = vi.fn(async () => { await response; return { status: 'pending' as const, sha256: null, width: 300, height: 1200 }; });
  files.metadata = metadata;
  const context = createChatContext({ locale: () => 'en-US', folderFileSize: folderPictureSize, layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  const view = createChatView({ context, state, parent: host });
  dispose = () => { view.dispose(); state.dispose(); context.dispose(); host.remove(); };
  state.transcript.history.seed([{ ...turn, items: [first, { kind: 'message', id: 'after', seq: 1, role: 'user', text: 'Following message' }] }]);
  const frame = () => {
    const box = host.querySelector('[data-attachment-chip]')?.getBoundingClientRect();
    const following = Array.from(host.querySelectorAll('*')).find(node => !node.children.length && node.textContent === 'Following message');
    return box && following ? [box.width, box.height, following.getBoundingClientRect().top] : undefined;
  };
  await expect.poll(frame).toBeDefined();
  const before = frame()!;
  expect(before.slice(0, 2)).toEqual(storedSize ? [70, 280] : [280, 160]);
  // A size the words carry is drawn at once and its record is not read; an unknown one is read for the next draw.
  await expect.poll(() => metadata.mock.calls.length).toBe(storedSize ? 0 : 1);
  release();
  await response;
  await Promise.resolve();
  await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  expect(frame()).toEqual(before);
  expect(host.querySelectorAll('[data-attachment-chip]')).toHaveLength(1);
  if (!storedSize) {
    const next = createChatState(context);
    try {
      expect(next.transcript.folderFileSize(id)).toEqual({ width: 300, height: 1200 });
      expect(metadata).toHaveBeenCalledTimes(1);
    } finally { next.dispose(); }
  }
});

it.each([true, false])('draws the original annotated message in the recipient timeline (legacy: %s)', async legacy => {
  const annotation = { number: 1, target: 'review.md (Line 68)', comment: 'Keep the complete decision.', promptText: '# Comments:\n\n## User Comment 1\nFile path: review.md' };
  const original = { ...source('file'), content_type: 'text', content: '', annotations: [annotation] } as MessageItem;
  const envelope = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${id}`, at: '', chat: 'chat', chatKind: 'topic',
    content: legacy ? annotation.promptText : annotation.comment, ...(!legacy ? { annotationContext: annotation.promptText } : {}) });
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context), host = document.createElement('div');
  host.style.cssText = 'width:640px;height:500px';
  document.body.append(host);
  const stop = connectDeliveredMessagePresentation(state, async () => original, vi.fn());
  const mount = vi.fn(({ root, message }: { root: HTMLElement; message: MessageItem }) => { root.textContent = message.annotations![0]!.comment; });
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: mount } });
  dispose = () => { stop(); view.dispose(); state.dispose(); context.dispose(); host.remove(); };
  state.transcript.history.seed([{ ...turn, items: [{ kind: 'message', role: 'user', seq: 0, id: 'input', text: envelope }] }]);
  // A topic delivery lands folded in the agent's own conversation; open its exchange record to read the message.
  await expect.poll(() => host.querySelector('[data-agent-activity] [data-collapse-id]')).toBeTruthy();
  host.querySelector<HTMLButtonElement>('[data-agent-activity] [data-collapse-id]')!.click();
  await expect.poll(() => mount.mock.calls.length).toBeGreaterThan(0);
  expect(mount.mock.calls[0]![0].message).toEqual(original);
  expect(host.textContent).toContain(annotation.comment);
  expect(host.textContent).not.toContain('User Comment 1');
});

it('opens a delivered picture on the same button after its thumbnail read failed once', async () => {
  followRendererSession('SIGNED_IN', 'test');
  const thumbnailRequested = Promise.withResolvers<void>();
  files.resolve.mockImplementationOnce(async () => {
    thumbnailRequested.resolve();
    throw new Error('temporary');
  }).mockResolvedValue({
    status: 'ready', revision: { content_type: 'image/png' }, content: async () => new Blob(['thumb']), dispose: async () => {},
  });
  const opened: ImageViewerRequest[] = [];
  const unregister = registerImageViewerHost(request => { opened.push(request); });
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context), host = document.createElement('div');
  document.body.append(host);
  const stop = connectDeliveredMessagePresentation(state, async () => source('image'), vi.fn());
  const resolveAttachment = (file: { id: string }) => resolveDeliveredAttachment(file.id);
  const view = createChatView({ context, state, parent: host, commands: {
    resolveAttachment, onViewAttachment: arg => openTranscriptImage(arg.attachment, arg.thumb, resolveAttachment, arg.onPreview),
  } });
  dispose = () => {
    opened[0]?.items[0]?.release?.();
    unregister(); stop(); view.dispose(); state.dispose(); context.dispose(); host.remove();
    followRendererSession('SIGNED_OUT', null);
  };
  state.transcript.history.seed([turn]);
  const button = () => host.querySelector<HTMLButtonElement>('[data-attachment-chip]');
  // The first thumbnail lazily loads the file reader. Start checking the error icon once that read has begun.
  await thumbnailRequested.promise;
  await expect.poll(() => button()?.querySelector('.gg-file-row-icon')).toBeTruthy();
  expect(files.resolve).toHaveBeenCalledOnce();
  const original = button()!;
  original.click();
  await expect.poll(() => opened.length).toBe(1);
  await expect(opened[0]!.items[0]!.preview!()).resolves.toMatch(/^blob:/);
  expect(files.resolve).toHaveBeenCalledTimes(2);
  expect(button()).toBe(original);
});

it('reads a delivered voice message as its words, before and after the original arrives', async () => {
  const voiceId = '44444444-3333-4444-8555-666666666666';
  const content = '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=1200\n[转写] Meet at three';
  const text = renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender', messageId: `msg:${voiceId}`, at: '', chat: 'chat', chatKind: 'dm',
    content: `${content}\n[Not on this computer. To read or change it: download_file {file: "gugu-file://33333333-4444-4555-8666-777777777777"}]` });
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = nativeChatAppearance;
  host.style.cssText = 'position:fixed;top:45px;left:0;width:640px;height:500px';
  document.body.append(host);
  let finish: (message: MessageItem) => void = () => {};
  const load = vi.fn(() => new Promise<MessageItem>(resolve => { finish = resolve; }));
  const stop = connectDeliveredMessagePresentation(state, load, vi.fn());
  const view = createChatView({ context, state, parent: host, commands: {} });
  dispose = () => { stop(); view.dispose(); state.dispose(); context.dispose(); host.remove(); };
  state.session.setPendingMessages([{ id: voiceId, text, received: true, held: true, delivery: { state: 'receiving' } }]);
  await expect.poll(() => load.mock.calls.length).toBe(1);
  await expect.poll(() => host.textContent).toContain('Meet at three');
  expect(host.textContent).not.toContain('durationMs');
  finish({ id: voiceId, content_type: 'attachment', retracted_at: null, content, file_item_id: 'voice' } as MessageItem);
  await expect.poll(() => state.session.state.deliveredMessage(voiceId)?.text).toBe('Meet at three');
  expect(host.textContent).not.toContain('durationMs');
});
