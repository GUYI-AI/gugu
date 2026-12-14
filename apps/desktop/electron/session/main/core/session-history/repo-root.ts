import { readFile, stat } from 'node:fs/promises';
import { isAbsentOrDenied } from '@gugu/session-core/files';
import { homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';

// spec session-page「会话历史」(#6083):本机原件按 git 仓库归节 —— 同一个仓库的子目录、worktree 并成一节
// (主人 2026-09-24 同意的改法:mac1 上 6500 条原件按 cwd 分出 1345 节,大多一两条,人找不到东西)。
//
// 判法只看磁盘:从目录往上找 `.git`。是目录 ⇒ 这里就是仓库根;是文件(`gitdir: …`)且指向
// `<主仓>/.git/worktrees/<名字>` ⇒ 这是主仓的一个 worktree,根 = 主仓;其它 gitdir(子模块)⇒ 自己是根。
// 目录已被删掉(用完即弃的 /tmp、codex worktree)读不到 ⇒ null,调用方按目录本身归节。
// home 目录本身是仓库(dotfiles)时不算:它会把 home 下所有不在别的仓库里的会话吞成一节,
// 正是 /Users 那种「太宽的项目」。

const CACHE_TTL_MS = 60_000;

/** Each folder's answer, as it is being read: folders under one root, asked together, read each folder once. */
let cache = new Map<string, Promise<string | null>>();
let cacheBornAt = 0;

async function gitEntryKind(dir: string): Promise<'dir' | 'file' | null> {
  try {
    const entry = await stat(resolve(dir, '.git'));
    return entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null;
  } catch (error) {
    // ENOENT / EACCES / 目录已删:这一级没有 .git,继续往上。Out of descriptors, an I/O error: not read, thrown.
    if (isAbsentOrDenied(error)) return null;
    throw error;
  }
}

async function rootOfGitFile(dir: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(resolve(dir, '.git'), 'utf8');
  } catch (error) {
    if (isAbsentOrDenied(error)) return dir;
    throw error;
  }
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!match) return dir;
  const gitdir = isAbsolute(match[1]) ? match[1] : resolve(dir, match[1]);
  const worktree = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(gitdir);
  return worktree ? worktree[1] : dir;
}

/**
 * `directory` 所在 git 仓库的根(worktree 归到主仓);不在任何仓库里、或目录读不到时为 null。Read off the event loop: a
 * request groups thousands of transcripts' folders (@@@groups-off-loop).
 */
export function findRepoRoot(directory: string, now: number = Date.now()): Promise<string | null> {
  if (now - cacheBornAt > CACHE_TTL_MS) {
    cache = new Map();
    cacheBornAt = now;
  }
  return rootOf(resolve(directory), homedir());
}

// 一级没有自己的 .git ⇒ 它的答案就是上一级的。A read that failed is no answer: it leaves the cache, to be read again.
function rootOf(dir: string, home: string): Promise<string | null> {
  let found = cache.get(dir);
  if (!found) {
    const reading = found = lookUp(dir, home);
    cache.set(dir, reading);
    reading.catch(() => { if (cache.get(dir) === reading) cache.delete(dir); });
  }
  return found;
}

async function lookUp(dir: string, home: string): Promise<string | null> {
  const kind = dir === home ? null : await gitEntryKind(dir);
  if (kind === 'dir') return dir;
  if (kind === 'file') return rootOfGitFile(dir);
  const parent = dirname(dir);
  return parent === dir ? null : rootOf(parent, home);
}

/** 测试用:清掉缓存(测试会在同一路径上前后造出不同的仓库形状)。 */
export function resetRepoRootCache(): void {
  cache = new Map();
  cacheBornAt = 0;
}
