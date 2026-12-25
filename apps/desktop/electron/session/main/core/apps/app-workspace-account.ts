import type { PageCall } from './app-page-link';
import type { AgentSessionContext } from './app-agent-context';
import { windowAppSelection } from './apps-root';
import { accountProcessModeOn } from '../../../../../shared/account-process-mode';

export type AppAccountRequest =
  /** One of the account's agents changed in the cloud (sessionpage/owned-agents-changed.ts). */
  | { kind: 'ownedAgentsChanged'; accountId: string; removed: boolean }
  | { kind: 'page'; accountId: string; call: PageCall }
  | { kind: 'roster'; accountId: string }
  /** The account's own switch and sound for notifications: the window shows what its Agents ask to (app-notifications.ts). */
  | { kind: 'notifications'; accountId: string }
  | { kind: 'folder'; accountId: string; deviceId: string; path: string }
  | { kind: 'session'; accountId: string; sessionId: string; includeAgent: boolean }
  | { kind: 'passwordRun'; accountId: string; requestId: string; sessionId: string; start: boolean }
  | { kind: 'draft'; accountId: string; workspace: string; id: string; text?: string | null };

type Request = (request: AppAccountRequest) => Promise<unknown>;
let request: Request | null = null;

/** Installed only by the desktop window whose session database belongs to another process. */
export function setWindowWorkspaceRequest(send: Request | null): void {
  request = send;
}

/** Capture the selection before locating the file. A → B → A also invalidates the old page's request. */
export function windowWorkspaceRequest() {
  if (!accountProcessModeOn()) return null;
  const selection = windowAppSelection();
  const send = request;
  if (!selection || !send) throw new Error('No account is serving App workspaces');
  const { accountId } = selection;
  const check = () => {
    if (windowAppSelection() !== selection) throw new Error('The account changed while opening the workspace');
  };
  const ask = async (input: AppAccountRequest) => {
    check();
    const result = await send(input);
    check();
    return result;
  };
  return {
    page: (call: PageCall) => ask({ kind: 'page', accountId, call }),
    roster: async () => new Map(await ask({ kind: 'roster', accountId }) as [string, string][]),
    notifications: () => ask({ kind: 'notifications', accountId }) as Promise<{ enabled: boolean; sound: boolean }>,
    folder: (deviceId: string, path: string) =>
      ask({ kind: 'folder', accountId, deviceId, path }) as Promise<{ projectId: string; workspaceId: string }>,
    session: (sessionId: string, includeAgent: boolean) =>
      ask({ kind: 'session', accountId, sessionId, includeAgent }) as Promise<AgentSessionContext | null>,
    /** Why this session may not run the password_run it asked for, or null (password-vault/account-runs.ts). */
    passwordRun: (run: { requestId: string; sessionId: string; start: boolean }) =>
      ask({ kind: 'passwordRun', accountId, ...run }) as Promise<string | null>,
    draft: (workspace: string, id: string, text: unknown) =>
      ask({ kind: 'draft', accountId, workspace, id, ...(text === undefined ? {} : { text: text === null ? null : String(text) }) }) as Promise<string | null | void>,
  };
}
