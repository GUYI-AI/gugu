import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalAttachmentStore } from './local-attachment-store';

// P2-6 on #5820: a stored copy whose removal failed stayed behind as an orphan, with no trace.
it('drops an attachment\'s record even when its stored copy cannot be removed, and says the copy stayed', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'attachments-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'photo.png');
  await writeFile(source, 'png');
  const warn = vi.fn();
  const store = new LocalAttachmentStore(join(root, 'store'), warn);
  const ref = await store.put({ originalPath: source, name: 'photo.png', mimeType: 'image/png' } as Parameters<LocalAttachmentStore['put']>[0]);
  const stored = (store as unknown as { records: Map<string, { source: { storedPath: string } }> }).records.get(ref.id)!.source.storedPath;
  // A directory where the copy was: unlink fails (EISDIR), not as absent.
  await rm(stored);
  await mkdir(stored);
  await store.delete(ref.id);
  expect(await store.get(ref.id)).toBeNull();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays on disk'), expect.objectContaining({ id: ref.id, path: stored }));

  // One already gone leaves nothing behind: nothing to say.
  warn.mockClear();
  const other = await store.put({ originalPath: source, name: 'photo.png', mimeType: 'image/png' } as Parameters<LocalAttachmentStore['put']>[0]);
  await rm((store as unknown as { records: Map<string, { source: { storedPath: string } }> }).records.get(other.id)!.source.storedPath);
  await store.delete(other.id);
  expect(warn).not.toHaveBeenCalled();
});
