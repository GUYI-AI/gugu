import { chmodSync, lstatSync, mkdirSync } from 'node:fs'

type PrivateDirFs = {
  mkdirSync: typeof mkdirSync
  lstatSync: typeof lstatSync
  chmodSync: typeof chmodSync
}

/**
 * codex app-server 对套接字父目录有硬要求:属于本用户(或 root),且组和其他人不可写 —— 否则直接以
 * 「socket parent must be owned by the user or root and prevent other users from replacing socket entries」退出。
 * 所以:① 目录按用户分(`gugu-cx-<uid>`:/tmp 是整机共用的,一个固定名字会被先来的那个用户占住);
 * ② 以 0700 建,已存在的(旧版本按 0002 umask 建成 0775)收回 0700;③ 是软链或属于别人就不用它。
 */
export function ensurePrivateSocketDir(dir: string, io: PrivateDirFs = { mkdirSync, lstatSync, chmodSync }): boolean {
  try {
    io.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = io.lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return false
    if ((stat.mode & 0o777) !== 0o700) io.chmodSync(dir, 0o700)
    return true
  } catch {
    return false
  }
}
