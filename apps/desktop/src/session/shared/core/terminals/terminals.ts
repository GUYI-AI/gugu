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

/**
 * A terminal in one of a group's folders on the machine that has it, opened from the group's folder page: no session, no
 * record — it lives as long as its tab. Its pty session id is `<the hidden task project>:folder-terminal:<id>`, so the
 * routing that carries a session's terminals to another machine carries these the same way (machine-routing.ts).
 */
export const FOLDER_TERMINAL_SCOPE = 'folder-terminal';

export type CreateFolderTerminalParams = {
  id: string;
  /** The group the folder is mounted on: the machine checks `path` is one of that group's folders there. */
  chatId: string;
  path: string;
  initialSize?: { cols: number; rows: number };
};

/** Prefix for the synthetic terminal ids of workspace lifecycle scripts. */
const LIFECYCLE_SCRIPT_TERMINAL_ID_PREFIX = 'script-lifecycle-';

export function createLifecycleScriptTerminalId(type: 'setup' | 'run' | 'teardown') {
  return `${LIFECYCLE_SCRIPT_TERMINAL_ID_PREFIX}${type}`;
}
