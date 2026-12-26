import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGuguHome } from '@gugu/core';
import { log } from '@main/lib/logger';

/**
 * @@@terminal-start-file - tmux refuses a command over about 16 KB, and a terminal's command carries the person's first
 * message. The command waits in a file of this account's own instead; the new terminal reads it and deletes it.
 */
const directory = () => join(resolveGuguHome(), 'terminal-starts');

export function writeTerminalStart(commandLine: string): string {
  mkdirSync(directory(), { recursive: true, mode: 0o700 });
  const file = join(directory(), randomUUID());
  writeFileSync(file, commandLine, { mode: 0o600, flag: 'wx' });
  return file;
}

/** What terminals that never opened left behind; called at boot, before any terminal starts. */
export function clearTerminalStarts(): void {
  try {
    rmSync(directory(), { recursive: true, force: true });
  } catch (error) {
    log.warn('Terminal start files could not be cleared', { error: String(error) });
  }
}
