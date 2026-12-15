import { platform } from 'node:os';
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
  const folder = kind === 'folder';
  const directory = folder ? target : dirname(target);
  // A removed folder can be reported only by its parent. Keep those exact names, including the nearest existing
  // parent of a deleted file whose open document is waiting for it to come back.
  const paths = [directory];
  if (kind === 'document') {
    for (let dir = directory; dir !== root && dirname(dir) !== dir; dir = dirname(dir)) paths.push(dirname(dir));
  }
  const watched = kind !== 'document' ? paths : paths.filter(dir => dir === root || existsSync(dir));
  if (!watched.length) throw new Error('No watchable parent directory');
  const feed = files.watchChanges(root, notify, {
    paths: watched,
    recursive: folder,
    ...(folder ? { ignore: ['**/{.git,node_modules}/**'] } : { exclude: (path: string) => path !== target && (kind !== 'document' || !target.startsWith(path + sep)) }),
  });
  if (!feed.success) throw new Error(feed.error.message);
  // Linux recursive feeds receive changes from the directories that have a single-level watch.
  const layer = folder && platform() === 'linux' ? files.watchDirectory(directory) : undefined;
  const stop = () => {
    if (layer?.success) layer.data();
    feed.data.unsubscribe();
  };
  try {
    if (layer && !layer.success) throw new Error(layer.error.message);
    const [ready] = await Promise.all([feed.data.ready(), layer?.data.ready()]);
    if (!ready.success) throw new Error(ready.error.message);
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
