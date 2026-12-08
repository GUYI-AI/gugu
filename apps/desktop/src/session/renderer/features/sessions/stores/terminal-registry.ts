import { observable } from 'mobx';
import { TerminalManagerStore } from '@renderer/features/sessions/terminals/terminal-manager';
import { aliasFixedId } from '@renderer/lib/machine-routing';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { folderTerminalScope } from '@shared/core/terminals/terminals';
import { bindLocalTerminals } from '../workspace-backend/local-workspace-backend';
import { bindTerminalLookup } from './terminal-lookup';

/** A group folder a terminal opens in: the machine that has it (null: this computer), its path there, the group it is on. */
export interface TerminalFolder {
  deviceId: string | null;
  chatId: string;
  path: string;
}

class TerminalRegistry {
  private readonly entries = observable.map<string, TerminalManagerStore>();
  private readonly folders = new Map<string, TerminalManagerStore>();

  acquire(sessionId: string, projectId: string): TerminalManagerStore {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const store = new TerminalManagerStore(projectId, sessionId);
    this.entries.set(sessionId, store);
    return store;
  }

  /**
   * The terminals opened in one of a group's folders on `deviceId` (null: this computer): the same store, with the folder's
   * scope in place of a session (folderTerminalScope) and the hidden project, aliased to that machine, routing the calls there.
   */
  folder({ deviceId, chatId, path }: TerminalFolder): TerminalManagerStore {
    const projectId = deviceId ? aliasFixedId(IMPLICIT_SESSION_HOME_PROJECT_ID, deviceId) : IMPLICIT_SESSION_HOME_PROJECT_ID;
    const scope = folderTerminalScope(chatId, path);
    const key = `${projectId} ${scope}`;
    let store = this.folders.get(key);
    if (!store) this.folders.set(key, (store = new TerminalManagerStore(projectId, scope)));
    return store;
  }

  get(sessionId: string): TerminalManagerStore | undefined {
    return this.entries.get(sessionId);
  }

  release(sessionId: string): void {
    const store = this.entries.get(sessionId);
    if (!store) return;
    store.dispose();
    this.entries.delete(sessionId);
  }
}

export const terminalRegistry = new TerminalRegistry();

// 终端页签经工作区后端找这条会话的终端(本机这一份就是这里)。
bindLocalTerminals((sessionId) => terminalRegistry.get(sessionId) ?? null);
// session-selectors reads this table the same way (terminal-lookup.ts), so it need not import this module.
bindTerminalLookup((sessionId) => terminalRegistry.get(sessionId));
