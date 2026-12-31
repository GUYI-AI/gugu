import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillSource } from '@shared/extensions/market-experts';
import { runProgram } from '../../../../foundation/run-program';
import { loginShellEnv } from '@main/utils/userEnv';
import { reviewGitEnv } from '../runtime/review-git-env';
import { getGitExecutable } from '../session-extension-services';

/**
 * A market skill's files, taken from the public repository that keeps them: the folder `path` at `commit`, plus the
 * repository's LICENSE when the folder has none. git fetches only those files (a sparse, blob-filtered fetch of that one
 * commit), so a small folder of a large repository stays a small download.
 *
 * `sha256` is over the files themselves, not over anything GitHub generates: for every file sorted by path,
 * `<path>\0<sha256 of its bytes>\n`. The market's build computes the same (gugu-apps `scripts/experts.mjs`).
 */
const MAX_FILES = 20_000;
const MAX_BYTES = 64 * 1024 * 1024;
const GIT_LIMIT_MS = 15 * 60_000;
// The same bytes on every computer, and nothing of the person's git setup runs on the fetched files.
const CONFIG = [
  'core.autocrlf=false', 'core.eol=lf', 'core.symlinks=false', 'core.longpaths=true', 'core.hooksPath=.git/no-hooks',
  'http.lowSpeedLimit=1000', 'http.lowSpeedTime=60',
].flatMap((entry) => ['-c', entry]);

async function filesOf(root: string, at = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, at), { withFileTypes: true })) {
    const path = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await filesOf(root, path));
    else if (entry.isFile()) found.push(path);
    else throw new Error(`${path} is not a plain file`);
  }
  return found;
}

export async function folderFingerprint(root: string): Promise<string> {
  const paths = (await filesOf(root)).sort((a, b) => (a < b ? -1 : 1));
  if (paths.length > MAX_FILES) throw new Error(`The skill folder has more than ${MAX_FILES} files`);
  const whole = createHash('sha256');
  let size = 0;
  for (const path of paths) {
    const bytes = await readFile(join(root, path));
    size += bytes.byteLength;
    if (size > MAX_BYTES) throw new Error(`The skill folder is over ${MAX_BYTES} bytes`);
    whole.update(`${path}\0${createHash('sha256').update(bytes).digest('hex')}\n`);
  }
  return whole.digest('hex');
}

/** Puts the files of `source` into the empty folder `dir`, checked against its fingerprint. */
export async function fetchPinnedFolder(
  source: SkillSource,
  dir: string,
  remote = (repo: string) => `https://github.com/${repo}.git`,
): Promise<void> {
  const checkout = `${dir}.git-checkout`;
  const env = reviewGitEnv({ processEnv: process.env, loginShellEnv: loginShellEnv() });
  const git = (...args: string[]) => runProgram(getGitExecutable(), [...CONFIG, ...args], { cwd: checkout, env, timeout: GIT_LIMIT_MS });
  try {
    await mkdir(checkout, { recursive: true });
    await git('init', '-q');
    await git('remote', 'add', 'origin', remote(source.repo));
    await git('sparse-checkout', 'set', '--no-cone', `/${source.path}/`, '/LICENSE');
    await git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', source.commit);
    await git('checkout', '-q', source.commit);
    const folder = join(checkout, source.path);
    // A link in place of the folder or one of its parents would take files from elsewhere.
    for (const [index] of source.path.split('/').entries()) {
      const step = join(checkout, ...source.path.split('/').slice(0, index + 1));
      if (!(await lstat(step)).isDirectory()) throw new Error(`${source.path} is not a folder of ${source.repo}`);
    }
    const license = join(checkout, 'LICENSE');
    if (await lstat(license).then((info) => info.isFile(), () => false)) {
      await cp(license, join(folder, 'LICENSE'), { force: false });
    }
    if (await folderFingerprint(folder) !== source.sha256) {
      throw new Error(`${source.repo}@${source.commit} does not hold the files the market published`);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(folder, dir);
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
}
