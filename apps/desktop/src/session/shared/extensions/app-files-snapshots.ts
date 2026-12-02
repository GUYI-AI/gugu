import type { FileHandle } from '@gugu/core/shared/fileResolver';
import type { FileSurface, FilesPlatform } from './app-files-core';
import type { Grant } from './file-sync-core';

// The held reads of stored files that `gugu.files` serves ranges from; `createAppFiles` builds one cache per instance.

// @@@read-snapshot - one read of a file's content (by its `updatedAt` stamp) per page (and program call, which owns its cancellable reads): the page
// that made it owns it, and it goes with the page — gone, closed or revoked (taken out of the group: read-contract §2.5).
// A page is not torn down by leaving its chat for another (App pages stay resident), so nothing waits for a next page.
export type ReadSnapshot = { pageId: number; extensionId: string; itemId: string; needs: Grant['needs']; actor: string | null; leases: number; active: number; file?: Promise<FileHandle>; timer?: ReturnType<typeof setTimeout> };

export function createReadSnapshots(platform: Pick<FilesPlatform, 'warn' | 'sync' | 'hasCapability'>) {
  const snapshots = new Map<string, ReadSnapshot>();
  const snapshotKey = (surface: FileSurface, itemId: string, stamp: string) => JSON.stringify([surface.pageId, surface.extensionId, surface.asAgent ?? null, surface.callId ?? null, itemId, stamp]);
  const disposeSnapshot = (key: string, entry: ReadSnapshot): Promise<void> => {
    clearTimeout(entry.timer);
    const file = entry.file;
    entry.file = undefined;
    if (entry.leases === 0 && snapshots.get(key) === entry) snapshots.delete(key);
    return file?.then(handle => handle.dispose()).catch((error: unknown) => platform.warn('File read snapshot could not be released', { error: String(error) })) ?? Promise.resolve();
  };
  const touch = (key: string, entry: ReadSnapshot): void => {
    clearTimeout(entry.timer);
    if (entry.active) return;
    entry.timer = setTimeout(() => disposeSnapshot(key, entry), 5 * 60_000);
    entry.timer.unref?.();
  };
  // The same capability check as `has` in `createAppFiles`, on the same platform, asked when a snapshot is taken.
  const has = (extensionId: string, capability: 'files:read' | 'files:write') => platform.hasCapability(extensionId, capability);
  const snapshot = (surface: FileSurface, itemId: string, stamp: string): ReadSnapshot => {
    surface.signal?.throwIfAborted();
    const key = snapshotKey(surface, itemId, stamp);
    let entry = snapshots.get(key);
    if (!entry) {
      // This registers the existing port's navigation/destruction lifecycle, not another byte transport.
      platform.sync.pageFor(surface.pageId, surface.extensionId);
      entry = { pageId: surface.pageId, extensionId: surface.extensionId, itemId, needs: null, actor: surface.asAgent ?? null, leases: 0, active: 0 };
      snapshots.set(key, entry);
      // A program call's reads end with the call; the key carries the call, so this entry is the call's own.
      const held = entry;
      surface.signal?.addEventListener('abort', () => { held.leases = 0; void disposeSnapshot(key, held); }, { once: true });
    }
    entry.needs = itemId === surface.itemId ? null : has(surface.extensionId, 'files:read') ? 'files:read' : 'files:write';
    touch(key, entry);
    return entry;
  };
  const releasePage = (pageId: number, docNames?: (grant: Grant) => boolean): void => {
    for (const [key, entry] of snapshots) {
      if (entry.pageId !== pageId) continue;
      if (docNames && !docNames({ docName: '', itemId: entry.itemId, access: 'ro', needs: entry.needs, ...(entry.actor ? { asAgent: entry.actor } : {}) })) continue;
      entry.leases = 0;
      disposeSnapshot(key, entry);
    }
  };
  return { snapshots, snapshotKey, disposeSnapshot, touch, snapshot, releasePage };
}
