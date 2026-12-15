import { log } from '@main/lib/logger';
import { existsSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import type { CanonicalPath, FileChangeUpdate, IFilesRuntime } from '@gugu/session-core/files';

/** Share the native directory handle. Only an explicit subtree subscription needs a recursive feed. */
export async function watchPath(
  files: IFilesRuntime,
  root: CanonicalPath,
  target: string,
  kind: 'file' | 'folder' | 'document',
  notify: (update: FileChangeUpdate) => void
): Promise<() => void> {
  if (kind === 'folder') {
    const feed = files.watchChanges(root, notify, { paths: [target], ignore: ['**/{.git,node_modules}/**'] });
    if (!feed.success) throw new Error(feed.error.message);
    const ready = await feed.data.ready();
    if (!ready.success) {
      feed.data.unsubscribe();
      throw new Error(ready.error.message);
    }
    return feed.data.unsubscribe;
  }

  // Follow the names on the way to a document. If a parent is absent, the next present one tells us when to descend.
  const folders = [dirname(target)];
  if (kind === 'document') {
    for (let dir = dirname(target); dir !== root && dirname(dir) !== dir; dir = dirname(dir)) folders.push(dirname(dir));
  }
  const leases = new Map<string, () => void>();
  let closed = false;
  const close = () => {
    closed = true;
    for (const stop of leases.values()) stop();
    leases.clear();
  };
  const attach = async () => {
    for (const dir of folders) {
      if (closed || leases.has(dir) || (kind === 'document' && dir !== root && !existsSync(dir))) continue;
      const feed = files.watchChanges(root, update => {
        if (closed) return;
        if (dir === dirname(target)) notify(update);
        else void attach().then(() => { if (!closed) notify({ kind: 'resync' }); }).catch(error => {
          log.warn('Cannot follow restored directory', { dir, error });
        });
      }, {
        paths: [dir], recursive: false,
        exclude: path => path !== target && (kind !== 'document' || !target.startsWith(path + sep)),
      });
      if (!feed.success) throw new Error(feed.error.message);
      leases.set(dir, feed.data.unsubscribe);
      const ready = await feed.data.ready();
      if (!ready.success) {
        feed.data.unsubscribe();
        leases.delete(dir);
        throw new Error(ready.error.message);
      }
    }
  };
  try {
    await attach();
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
