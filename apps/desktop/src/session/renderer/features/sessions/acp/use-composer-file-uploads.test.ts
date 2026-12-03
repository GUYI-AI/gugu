import { describe, expect, it, vi } from 'vitest';
import type { ComposerAttachment } from '@gugu/session-ui/react/components';

// A file dropped on a session page goes into the agent's DM folder through the one placement (`placeTurnFile`, the same
// put as a Files upload), and the turn carries it: what the turn shows and the lines its agent reads.
const placeTurnFile = vi.fn();
vi.mock('@/lib/attachmentsEndpoint', () => ({ placeTurnFile: (...args: unknown[]) => placeTurnFile(...args) }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));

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
  it('places each dropped file into the agent DM with the shared placement; the turn carries it with the lines its agent reads', async () => {
    const placed = { itemId: 'item-1', name: 'brief.txt', mimeType: 'text/plain', sizeBytes: 5,
      promptText: '[附件] brief.txt (text/plain)\n[Not on this computer. To read or change it: download_file {file: "gugu-file://item-1"}]' };
    placeTurnFile.mockReset().mockImplementation(async (_file: File, _to: unknown, options: { onProgress?: (sent: number, total: number) => void }) => {
      options.onProgress?.(5, 5);
      return placed;
    });
    const { uploads, to, chips } = composer();
    const file = new File(['hello'], 'brief.txt', { type: 'text/plain' });
    await expect(uploads.add({ id: 'chip', name: file.name, kind: 'file', mimeType: file.type }, file)).resolves.toBe(true);
    expect(to).toHaveBeenCalledOnce();
    expect(placeTurnFile).toHaveBeenCalledExactlyOnceWith(file, { chatId: 'agent-dm', owner: 'owner' }, { signal: expect.any(AbortSignal), onProgress: expect.any(Function) });
    expect(uploads.files(['chip'])).toEqual([placed]);
    expect(uploads.files(['chip'])[0]!.promptText).toContain('download_file {file: "gugu-file://item-1"}');
    expect(chips()).toEqual([expect.objectContaining({ id: 'chip', state: 'done' })]);
  });

  it('a file that does not go in says so on its chip, is not sent, and a retry places it again', async () => {
    placeTurnFile.mockReset().mockRejectedValueOnce(new Error('Upload refused')).mockResolvedValueOnce({ itemId: 'item-2', name: 'a.bin', mimeType: 'application/octet-stream', sizeBytes: 1, promptText: '[附件] a.bin' });
    const { uploads, chips } = composer();
    const file = new File(['x'], 'a.bin');
    await expect(uploads.add({ id: 'chip', name: file.name, kind: 'file' }, file)).resolves.toBe(false);
    expect(chips()).toEqual([expect.objectContaining({ state: 'error', meta: 'composer.attachmentUploadFailed', retryable: true })]);
    expect(await uploads.waitForUploads()).toBe(false);
    expect(uploads.files(['chip'])).toEqual([]);
    uploads.retry('chip');
    expect(await uploads.waitForUploads()).toBe(true);
    expect(uploads.files(['chip'])).toEqual([expect.objectContaining({ itemId: 'item-2' })]);
  });
});
