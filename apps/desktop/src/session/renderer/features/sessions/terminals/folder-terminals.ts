import { observable, runInAction } from 'mobx';
import { messageForUser } from '@/lib/account/userFacingError';
import { TOO_OLD_CODES } from '@renderer/features/remote-hosts/connection-status';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { rpcOn } from '@renderer/lib/ipc';
import { aliasFixedId } from '@renderer/lib/machine-routing';
import { PtySession } from '@renderer/lib/pty/pty-session';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { FOLDER_TERMINAL_SCOPE } from '@shared/core/terminals/terminals';
import type { WorkspaceTerminalRecord, WorkspaceTerminals } from '../workspace-backend/workspace-terminal-backend';

/** A group folder a terminal opens in: the machine that has it (null: this computer), its path there, the group it is on. */
export interface FolderTerminalPlace {
  chatId: string;
  deviceId: string | null;
  path: string;
  /** The tab's name. */
  name: string;
}

/**
 * The terminals a chat's strip opened in its group's folders (`createFolderTerminal`), seen as the terminal tab sees a
 * session's (WorkspaceTerminals): the same tab, the same view. No record: a terminal lives as long as its tab, and its
 * shell ends with it. One on another machine runs there, its frames on that machine's link (`rpcOn` and the pty id's alias).
 */
class ChatFolderTerminals implements WorkspaceTerminals {
  readonly isLoaded = true;
  readonly terminals = observable.map<string, WorkspaceTerminalRecord>({}, { deep: false });
  readonly sessions = observable.map<string, PtySession>({}, { deep: false });
  private readonly failures = observable.map<string, string>();
  private readonly places = new Map<string, FolderTerminalPlace>();

  open(place: FolderTerminalPlace): string {
    const id = crypto.randomUUID();
    this.places.set(id, place);
    runInAction(() => this.terminals.set(id, { data: { name: place.name } }));
    this.start(id);
    return id;
  }

  failure(id: string): string | null {
    return this.failures.get(id) ?? null;
  }

  retry(id: string): void {
    if (this.places.has(id)) this.start(id);
  }

  closeTerminal(id: string): void {
    const place = this.places.get(id);
    if (!place) return;
    this.places.delete(id);
    const session = this.sessions.get(id);
    runInAction(() => {
      this.terminals.delete(id);
      this.sessions.delete(id);
      this.failures.delete(id);
    });
    session?.destroy();
    void rpcOn(place.deviceId).terminals.deleteFolderTerminal({ id })
      .catch((error: unknown) => log.error('Failed to end a folder terminal', { id, error }));
  }

  /** The shell starts once the tab's xterm has measured its grid, as a session's terminal does (@@@spawn-at-measured-grid). */
  private start(id: string): void {
    const place = this.places.get(id)!;
    const projectId = place.deviceId ? aliasFixedId(IMPLICIT_SESSION_HOME_PROJECT_ID, place.deviceId) : IMPLICIT_SESSION_HOME_PROJECT_ID;
    let started = false;
    const session = new PtySession(makePtySessionId(projectId, FOLDER_TERMINAL_SCOPE, id), undefined, undefined, undefined, {
      onGridMeasured: (initialSize) => {
        if (started) return;
        started = true;
        rpcOn(place.deviceId).terminals
          .createFolderTerminal({ id, chatId: place.chatId, path: place.path, ...(initialSize ? { initialSize } : {}) })
          .catch((error: unknown) => {
            log.error('Failed to open a folder terminal', { id, error });
            if (!this.places.has(id) || this.sessions.get(id) !== session) return;
            // No shell: the tab says why, with 再试一次 (its view draws the failure where no session is).
            session.destroy();
            runInAction(() => {
              this.sessions.delete(id);
              this.failures.set(id, failureText(place, error));
            });
          });
      },
    });
    runInAction(() => {
      this.failures.delete(id);
      this.sessions.set(id, session);
    });
  }
}

/** Why no shell came: a machine whose Gugu predates folder terminals says so by name, as other features do (TOO_OLD_CODES). */
function failureText(place: FolderTerminalPlace, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (place.deviceId && typeof code === 'string' && TOO_OLD_CODES.has(code)) {
    return translateSessionMessage('remoteHost.notice.serverTooOld', { device: remoteHostsStore.device(place.deviceId)?.label ?? place.name });
  }
  return messageForUser(error);
}

const byChat = new Map<string, ChatFolderTerminals>();

/** The folder terminals of one chat's strip. */
export function chatFolderTerminals(chatId: string): ChatFolderTerminals {
  let found = byChat.get(chatId);
  if (!found) byChat.set(chatId, (found = new ChatFolderTerminals()));
  return found;
}
