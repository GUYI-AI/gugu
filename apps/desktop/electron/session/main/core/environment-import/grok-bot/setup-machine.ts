// Copied from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), server/setup-import.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304. Only SetupFs, SetupMachine, its node:fs reader and thisMachine are taken; the rest of that file (other tools' setup) is not. See THIRD_PARTY_NOTICES.md.
//
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { homedir } from "node:os";

export interface SetupFs {
  lstat(path: string): Stats | null;
  readdir(path: string): string[] | null;
  readlink(path: string): string | null;
  realpath(path: string): string | null;
  /** A regular file of at most `max` bytes; `follow: false` refuses a symlink, `oneLink` a file with other hard links. */
  read(path: string, max: number, follow?: boolean, oneLink?: boolean): Buffer | null;
}

export interface SetupMachine {
  home: string;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  fs: SetupFs;
}


const nodeFs: SetupFs = {
  lstat: (path) => {
    try { return lstatSync(path); } catch { return null; }
  },
  readdir: (path) => {
    try { return readdirSync(path); } catch { return null; }
  },
  readlink: (path) => {
    try { return readlinkSync(path).replace(/^\\\\\?\\/, ""); } catch { return null; }
  },
  realpath: (path) => {
    try { return realpathSync(path); } catch { return null; }
  },
  read: (path, max, follow = true, oneLink = false) => {
    let fd: number | null = null;
    try {
      // Checked before opening, and opened non-blocking: a FIFO in place of a file must not hang the request.
      const before = follow ? statSync(path) : lstatSync(path);
      if (!before.isFile() || before.size > max || (oneLink && before.nlink > 1)) return null;
      const noFollow = !follow && process.platform !== "win32" ? constants.O_NOFOLLOW : 0;
      const nonBlock = process.platform !== "win32" ? constants.O_NONBLOCK : 0;
      fd = openSync(path, constants.O_RDONLY | noFollow | nonBlock);
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.size > max || (oneLink && opened.nlink > 1)) return null;
      const buffer = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < buffer.length) {
        const count = readSync(fd, buffer, offset, buffer.length - offset, offset);
        if (count <= 0) break;
        offset += count;
      }
      return buffer.subarray(0, offset);
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch {}
      }
    }
  },
};

export function thisMachine(): SetupMachine {
  return { home: homedir(), platform: process.platform, env: process.env, fs: nodeFs };
}

/** Match every component against the physical home, so a link in a parent cannot redirect an import. */
export function plainHomePath(machine: SetupMachine, path: string): boolean {
  const suffix = relative(machine.home, path);
  const home = machine.fs.realpath(machine.home);
  return !!home && !isAbsolute(suffix) && !suffix.startsWith('..') && machine.fs.realpath(path) === join(home, suffix);
}
