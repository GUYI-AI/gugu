import type { TerminalShellId } from './terminal-settings';

export type Terminal = {
  id: string;
  projectId: string;
  /** 这个终端属于哪条会话。 */
  sessionId: string;
  ssh?: boolean;
  shellId: TerminalShellId;
  name: string;
};

export type CreateTerminalParams = {
  id: string;
  projectId: string;
  sessionId: string;
  name: string;
  shell?: TerminalShellId;
  initialSize?: { cols: number; rows: number };
};

/** A group folder's id on the terminal path: a hash of the path, so it stays a routable id (no `:`, `/`, spaces). */
export function folderTerminalScope(chatId: string, path: string): string {
  const key = path.replace(/[\\/]+$/, '') || path;
  let hash = 0xcbf29ce484222325n;
  for (const unit of new TextEncoder().encode(key)) hash = ((hash ^ BigInt(unit)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return `folder_${chatId}_${hash.toString(16).padStart(16, '0')}`;
}

export function folderTerminalChat(scope: string): string | null {
  return /^folder_([^_]+)_[0-9a-f]{16}$/.exec(scope)?.[1] ?? null;
}

/** Prefix for the synthetic terminal ids of workspace lifecycle scripts. */
const LIFECYCLE_SCRIPT_TERMINAL_ID_PREFIX = 'script-lifecycle-';

export function createLifecycleScriptTerminalId(type: 'setup' | 'run' | 'teardown') {
  return `${LIFECYCLE_SCRIPT_TERMINAL_ID_PREFIX}${type}`;
}
