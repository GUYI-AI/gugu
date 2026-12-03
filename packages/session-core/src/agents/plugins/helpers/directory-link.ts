import { isAbsolute } from 'node:path';

/**
 * The link type for a link that points at a directory. On Windows a `'dir'` symlink needs
 * SeCreateSymbolicLinkPrivilege (Developer Mode or admin) and fails with EPERM on a normal
 * account; a junction needs no privilege but must point at an absolute path. Everywhere else
 * `'dir'` is the plain directory symlink.
 */
export function directoryLinkType(target: string): 'junction' | 'dir' {
  return process.platform === 'win32' && isAbsolute(target) ? 'junction' : 'dir';
}
