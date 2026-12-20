import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, type Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers';
import { log } from '@gugu/session-shared/logger';

/**
 * @@@agy-state-view - agy keeps a cache of every MCP server's tools in `<gemini-dir>/antigravity-cli/mcp/<server>/`,
 * rewritten through one fixed `<tool>.json.tmp` path each time a server answers `tools/list`: at start, and again on
 * every `list_changed`. Two `agy acp` processes on one `--gemini-dir` that write the same server together collide:
 * the second rename finds no tmp file, agy logs "Failed to write server states, eagerly loading all tools" and that
 * server's tools join the eager budget, where the longest (gugu's send tools) are silently dropped. On a Linux test
 * machine, 6 agy started together on one dir with a shared `list_changed` 6 s later: 11 of 18 processes failed a write
 * (agy 1.5.25, 2026-12-06). agy has no setting that moves or disables this cache.
 *
 * So each process gets its own gemini-dir, a view: every entry links to the shared one except `antigravity-cli/mcp`,
 * which is the process's own. Same burst over views: 0 of 18. Conversations, brain, config, skills and the sign-in stay
 * shared through the links. A file agy replaces by rename (`jetbox_summaries_proto.pb`, its resume list) or creates
 * new becomes the view's own; releasing the view moves those back into the shared dir, newest wins, as two `agy`
 * terminals on one home would leave it.
 *
 * Views live beside the shared dir, named after the process that opened them. Opening a view collects the views of
 * processes that are gone, so a killed app leaves nothing behind past its next start.
 */
export function openAntigravityStateView(root: string): { dir: string; release: () => void } {
  const views = join(dirname(root), `${basename(root)}-views`);
  collectOrphanViews(views, root);
  const cli = join(root, 'antigravity-cli');
  // Made in the shared dir first, or agy would make them inside the view: a conversation begun there is not
  // loadable from another process until the view is released.
  for (const shared of ['conversations', 'brain']) mkdirSync(join(cli, shared), { recursive: true });
  const dir = join(views, `${process.pid}-${randomUUID().slice(0, 8)}`);
  mkdirSync(join(dir, 'antigravity-cli', 'mcp'), { recursive: true });
  linkEntries(root, dir, 'antigravity-cli');
  linkEntries(cli, join(dir, 'antigravity-cli'), 'mcp');
  let released = false;
  return {
    dir,
    release: () => {
      if (released) return;
      released = true;
      releaseView(dir, root);
    },
  };
}

function linkEntries(from: string, to: string, own: string): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name === own) continue;
    const target = join(from, entry.name);
    const link = join(to, entry.name);
    if (statSync(target).isDirectory()) symlinkSync(target, link, directoryLinkType(target));
    // Windows makes a file symlink only with developer mode; a hard link needs nothing and reads the same file.
    else if (process.platform === 'win32') linkSync(target, link);
    else symlinkSync(target, link);
  }
}

/** A file or folder in the view is open in another process (Windows), or another Gugu process is collecting it too. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'ENOENT']);

/** A held view stays for the next collection: it must neither end this process nor keep another session from starting. */
function releaseView(dir: string, root: string): void {
  try {
    mergeBack(dir, root, 'antigravity-cli');
    mergeBack(join(dir, 'antigravity-cli'), join(root, 'antigravity-cli'), 'mcp');
    removeView(dir);
  } catch (error) {
    if (!HELD.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    log.warn('Antigravity state view is held by another process and stays for now', { dir, error });
  }
}

/**
 * @@@view-removal-unlinks - never `rmSync(dir, { recursive: true })` here. In Electron on Windows (45.3.4, Node 24.22.3)
 * it walks through directory junctions and deletes what they point at: the shared conversations, brain, config and
 * skills. Plain Node on Windows does not, so a test under Node cannot see it. Each link is unlinked as a link instead.
 */
function removeView(path: string): void {
  if (!lstatSync(path).isDirectory()) { unlinkSync(path); return; }
  for (const name of readdirSync(path)) removeView(join(path, name));
  rmdirSync(path);
}

/** Entries the view made its own (not links to the shared one) move into the shared dir, unless it has a newer one. */
function mergeBack(from: string, to: string, own: string): void {
  let entries: string[];
  try { entries = readdirSync(from); } catch { return; }
  for (const name of entries) {
    if (name === own) continue;
    const mine = join(from, name);
    const info = lstatSync(mine);
    if (info.isSymbolicLink()) continue;
    const shared = join(to, name);
    // A refreshed token renamed in the view must not displace a live reference to the terminal sign-in.
    if (name === 'antigravity-oauth-token' && lstatSync(shared, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    let theirs: Stats | null = null;
    try { theirs = statSync(shared); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (theirs && theirs.ino === info.ino && theirs.dev === info.dev) continue;
    if (theirs && (info.isDirectory() || theirs.isDirectory() || theirs.mtimeMs >= info.mtimeMs)) continue;
    renameSync(mine, shared);
  }
}

function collectOrphanViews(views: string, root: string): void {
  let entries: string[];
  try { entries = readdirSync(views); } catch { return; }
  for (const name of entries) {
    const pid = Number.parseInt(name, 10);
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) continue;
    releaseView(join(views, name), root);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
