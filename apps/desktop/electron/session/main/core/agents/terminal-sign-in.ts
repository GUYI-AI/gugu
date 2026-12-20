import { lstat, mkdir, readFile, readlink, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers';
import { ensureAntigravityVault } from './antigravity-auth-slot';

type FileProvider = 'claude' | 'antigravity';
const files = { claude: '.credentials.json', antigravity: 'antigravity-cli/antigravity-oauth-token' };

async function entry(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

// A junction at any of these levels could turn a local detach into an unlink in the personal profile.
async function checkReferenceRoot(provider: FileProvider, root: string) {
  const paths = [dirname(dirname(dirname(root))), dirname(dirname(root)), dirname(root), root];
  if (provider === 'antigravity') paths.push(join(root, 'antigravity-cli'));
  for (const path of paths) {
    if ((await entry(path))?.isSymbolicLink()) throw new Error('The sign-in reference directory must not be a link.');
  }
}

export async function hasLinkedSignIn(provider: FileProvider, root: string): Promise<boolean> {
  return (await entry(join(root, files[provider])))?.isSymbolicLink() === true;
}

/** A separate profile keeps both the managed sign-in and named account rotation away from the terminal file.
 * Only link the file by name: a hard link would keep the old account after the CLI replaces its token by rename.
 * Never copy OAuth tokens or substitute a different account if the terminal is signed out. */
export async function terminalProfile(provider: FileProvider, root: string, managed: string, personal: string): Promise<void> {
  await checkReferenceRoot(provider, root);
  if (!isAbsolute(personal) || !relative(personal, root) || !relative(personal, managed)) {
    throw new Error('Choose a separate, absolute terminal configuration directory.');
  }
  const source = join(personal, files[provider]);
  let token: unknown;
  try {
    const data = JSON.parse(await readFile(source, 'utf8'));
    token = provider === 'claude' ? data?.claudeAiOauth?.accessToken : data?.token?.refresh_token;
  } catch { /* Never include file contents or a parser exception in diagnostics. */ }
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('No readable terminal file sign-in. Sign in with the CLI first. Keychain-only accounts are unsupported.');
  }
  if (provider === 'antigravity') await ensureAntigravityVault(root, managed);
  else {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const name of ['projects', 'skills', 'commands', 'agents']) {
      const target = join(managed, name);
      await mkdir(target, { recursive: true, mode: 0o700 });
      await ensureReference(target, join(root, name), directoryLinkType(target));
    }
  }
  await ensureReference(source, join(root, files[provider]), 'file');
}

async function ensureReference(source: string, destination: string, type: 'file' | 'junction' | 'dir') {
  try {
    await symlink(source, destination, type);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
      throw new Error('Terminal sign-in needs permission to create symbolic links. On Windows check Developer Mode, or use Gugu storage.');
    }
    if (code !== 'EEXIST') throw error;
    if (!(await entry(destination))?.isSymbolicLink()) {
      throw new Error('A local file replaced the terminal reference. Switch to Gugu storage and review the terminal-reference profile.');
    }
    if (relative(resolve(dirname(destination), await readlink(destination)), source)) {
      throw new Error('Terminal sign-in reference changed. Check the CLI directory and switch back to Gugu storage first.');
    }
  }
}

/** Never remove a regular file, even if a CLI has replaced our link since launch. */
export async function detachTerminalProfile(provider: FileProvider, root: string): Promise<void> {
  await checkReferenceRoot(provider, root);
  if (await hasLinkedSignIn(provider, root)) await unlink(join(root, files[provider]));
}
