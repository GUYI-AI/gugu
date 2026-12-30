import { describe, expect, it, vi } from 'vitest';
import type { ComposerAttachment } from '@gugu/session-ui/react/components';

// A file dropped on a session page goes into the agent's DM folder through the one placement (`placeFolderFile`, the same
// put as a Files upload), and the turn's words carry its link.
const placeFolderFile = vi.fn();
vi.mock('@/lib/attachmentsEndpoint', () => ({ placeFolderFile: (...args: unknown[]) => placeFolderFile(...args) }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
// The send holds each file (sentFileCopies): one in the folder under its folder file, any other under a held link.
const holdTurnFile = vi.fn(async (file: File, where: { inFolder: { itemId: string; name: string } } | { folderChatId: string }) =>
  'inFolder' in where ? where.inFolder : { itemId: `held:${where.folderChatId}`, name: file.name });
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ holdTurnFile: (...args: Parameters<typeof holdTurnFile>) => holdTurnFile(...args) }));

const { createComposerFileUploads } = await import('./use-composer-file-uploads');

function composer(to = vi.fn(async () => ({ chatId: 'agent-dm', owner: 'owner' }))) {
  let chips: ComposerAttachment[] = [];
  const uploads = createComposerFileUploads(() => ({
    to,
    setAttachments: (next) => { chips = typeof next === 'function' ? next(chips) : next; },
    translate: (key) => key,
  }));
  return { uploads, to, chips: () => chips };
}

describe('session composer files', () => {
  it('labels the whole percent reached during upload', async () => {
    const { uploads, chips } = composer();
    let meta: string | undefined;
    placeFolderFile.mockReset().mockImplementation(async (file: File, _to: unknown, options: { onProgress: (sent: number, total: number) => void }) => {
      options.onProgress(57, file.size);
      meta = chips()[0]?.meta;
      return { itemId: 'item-1', name: file.name };
    });
    const file = new File(['a'.repeat(100)], 'brief.txt');
    await uploads.add({ id: 'chip', name: file.name, kind: 'file' }, file);
    expect(meta).toContain('57%');
  });

  it('places each dropped file into the agent DM with the shared placement; the turn links that folder file', async () => {
    const placed = { itemId: 'item-1', name: 'brief.txt' };
    placeFolderFile.mockReset().mockImplementation(async (_file: File, _to: unknown, options: { onProgress?: (sent: number, total: number) => void }) => {
      options.onProgress?.(5, 5);
      return placed;
    });
    const { uploads, to, chips } = composer();
    const file = new File(['hello'], 'brief.txt', { type: 'text/plain' });
    await expect(uploads.add({ id: 'chip', name: file.name, kind: 'file', mimeType: file.type }, file)).resolves.toBe(true);
    expect(to).toHaveBeenCalledOnce();
    expect(placeFolderFile).toHaveBeenCalledExactlyOnceWith(file, { chatId: 'agent-dm', owner: 'owner' }, { signal: expect.any(AbortSignal), onProgress: expect.any(Function) });
    expect(await uploads.handOver(['chip'])).toEqual(new Map([['chip', placed]]));
    expect(holdTurnFile).toHaveBeenLastCalledWith(file, { inFolder: placed });
    expect(chips()).toEqual([expect.objectContaining({ id: 'chip', state: 'done' })]);
  });

  it('a file that does not go in says so on its chip, is not sent, and a retry places it again', async () => {
    placeFolderFile.mockReset().mockRejectedValueOnce(new Error('Upload refused')).mockResolvedValueOnce({ itemId: 'item-2', name: 'a.bin' });
    const { uploads, chips } = composer();
    const file = new File(['x'], 'a.bin');
    await expect(uploads.add({ id: 'chip', name: file.name, kind: 'file' }, file)).resolves.toBe(false);
    expect(chips()).toEqual([expect.objectContaining({ state: 'error', meta: 'composer.attachmentUploadFailed', retryable: true })]);
    expect(uploads.failed(['chip'])).toBe(true);
    uploads.retry('chip');
    await vi.waitFor(() => expect(chips()).toEqual([expect.objectContaining({ state: 'done' })]));
    expect(uploads.failed(['chip'])).toBe(false);
    expect(await uploads.handOver(['chip'])).toEqual(new Map([['chip', expect.objectContaining({ itemId: 'item-2' })]]));
  });

  it('keeps a retryable file when the folder lookup fails during send', async () => {
    let rejectLookup!: (error: Error) => void;
    const location = new Promise<{ chatId: string; owner: string }>((_, reject) => { rejectLookup = reject; });
    const { uploads, chips, to } = composer();
    to.mockReturnValueOnce(location);
    const file = new File(['draft'], 'brief.txt');
    const placed = { itemId: 'item-1', name: file.name };
    placeFolderFile.mockReset().mockResolvedValue(placed);
    const adding = uploads.add({ id: 'chip', name: file.name, kind: 'file' }, file);
    const sending = uploads.handOver(['chip']);
    rejectLookup(new Error('Folder unavailable'));

    await expect(sending).rejects.toThrow('Folder unavailable');
    expect(await adding).toBe(false);
    expect(chips()).toEqual([expect.objectContaining({ state: 'error', retryable: true })]);
    expect(uploads.draftFile('chip')).toBe(file);
    expect(placeFolderFile).not.toHaveBeenCalled();

    uploads.retry('chip');
    await vi.waitFor(() => expect(chips()).toEqual([expect.objectContaining({ state: 'done' })]));
    expect(to).toHaveBeenCalledTimes(2);
    expect(await uploads.handOver(['chip'])).toEqual(new Map([['chip', placed]]));
  });

  it('a send never waits for a file still going in: it stops here and goes with the turn, drawn from this device', async () => {
    let signal: AbortSignal | undefined;
    placeFolderFile.mockReset().mockImplementation((_file: File, _to: unknown, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => {});
    });
    const { uploads } = composer();
    const file = new File(['x'.repeat(1000)], 'big.png', { type: 'image/png' });
    void uploads.add({ id: 'chip', name: file.name, kind: 'image', mimeType: file.type, previewUrl: 'blob:preview' }, file);
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(await uploads.handOver(['chip'])).toEqual(new Map([['chip', { itemId: 'held:agent-dm', name: 'big.png' }]]));
    expect(holdTurnFile).toHaveBeenLastCalledWith(file, { folderChatId: 'agent-dm' });
    expect(signal!.aborted).toBe(true);
    expect(uploads.has('chip')).toBe(false);
  });

  // The signal is the person's cancel: what still goes up beside a placed file (its preview) is not cancelled with the chip.
  it('cancels nothing of a file already placed when its chip is let go', async () => {
    const signals: AbortSignal[] = [];
    placeFolderFile.mockReset().mockImplementation(async (file: File, _to: unknown, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return { itemId: 'item-1', name: file.name };
    });
    const { uploads } = composer();
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
    for (const let_go of [() => uploads.forget('chip'), () => uploads.keepOnly(new Set()), () => uploads.clear()]) {
      await uploads.add({ id: 'chip', name: file.name, kind: 'file' }, file);
      let_go();
    }
    expect(signals.map(signal => signal.aborted)).toEqual([false, false, false]);
  });
});
