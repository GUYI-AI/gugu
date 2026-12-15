import { log } from '@main/lib/logger';
import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalPath, isFileNotFoundError, type CanonicalPath, type FileChangeUpdate, type IFilesRuntime } from '@gugu/session-core/files';

/** Share the native directory handle. Only an explicit subtree subscription needs a recursive feed. */
export async function watchPath(
  files: IFilesRuntime,
  root: CanonicalPath,
  target: string,
  kind: 'file' | 'folder' | 'document',
  notify: (update: FileChangeUpdate) => void,
  requireExisting = false
): Promise<() => void> {
  // Each parent follows just the next name. An inode can move with its entire subtree and keep emitting
  // events at the old spelling, even after a different directory has appeared there.
  const dirs = [kind === 'folder' ? target : dirname(target)];
  // A tree watcher cannot see its own name move on Linux. Only the parent follows that one name;
  // the recursive subscription still starts at the workspace itself.
  const namedRoot = process.platform === 'linux' && kind === 'folder' && target === root;
  const anchor = namedRoot ? canonicalPath(dirname(root)) : root;
  while (dirs[0] !== anchor) {
    const parent = dirname(dirs[0]!);
    if (parent === dirs[0]) throw new Error('Watch target is outside the workspace');
    dirs.unshift(parent);
  }
  const leases: Array<{ identity: string; stop: () => void }> = [];
  const releaseFrom = (index: number) => {
    for (const lease of leases.splice(index).reverse()) lease.stop();
  };
  let closed = false;
  const close = () => { closed = true; releaseFrom(0); };
  let pending: Promise<void>;

  const follow = async (initial = false) => {
    let changed = false;
    for (const [index, dir] of dirs.entries()) {
      if (closed) return;
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      const identity = stat?.isDirectory() ? stat.dev + ':' + stat.ino : undefined;
      // A named Linux root has already changed streams before the parent batch arrives.
      if (identity && leases[index] && (leases[index].identity === identity || (namedRoot && dir === root))) continue;
      changed ||= !!identity || leases.length > index;
      releaseFrom(index);
      const required = index === 0 || (initial && requireExisting);
      if (!identity) {
        if (required) throw new Error('Not a directory: ' + dir);
        break; // The closest existing ancestor will report when this name returns.
      }

      if (!await attach(index, dir, identity, required)) break;
    }
    return changed;
  };

  const attach = async (index: number, dir: string, identity: string, required: boolean): Promise<boolean> => {
    const leaf = index === dirs.length - 1;
    const child = dirs[index + 1] ?? target;
    const feed = files.watchChanges(index === 0 ? anchor : root, update => {
      if (closed || leases[index] !== lease) return;
      pending = pending.then(async () => {
        if (closed || leases[index] !== lease) return;
        const replaced = await follow();
        if (closed) return;
        if (replaced || update.kind === 'resync') notify({ kind: 'resync' });
        else if (leaf) notify(update);
      }).catch(error => log.warn('Cannot follow watched path', { dir, error }));
    }, leaf && kind === 'folder'
      ? { paths: [dir], ignore: ['**/{.git,node_modules}/**'] }
      : { paths: [dir], recursive: false, exclude: path => path !== child });
    if (!feed.success) throw new Error(feed.error.message);
    const lease = { identity, stop: feed.data.unsubscribe };
    leases.push(lease);
    const ready = await feed.data.ready();
    if (!ready.success) {
      releaseFrom(index);
      if (!required && isFileNotFoundError(ready.error)) return false;
      throw new Error(ready.error.message);
    }
    return true;
  };

  try {
    pending = follow(true).then(() => {});
    await pending;
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
