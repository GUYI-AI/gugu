import type { Device } from '@gugu/core/shared/types/chat';
import type { AppScriptRun } from '@shared/extensions/bridge-protocol';
import type { AppBundleAction, AppBundlePart, AppCallAction, AppMessageOptions, AppMessageReceipt, AppPutAction, AppSpawnAction, SessionpageSessionSummary, UnreachedMachine } from '@gugu/session-core/session-record/contract';

/**
 * 别的机器,由宿主接上(列会话、收一条,与手机同一套方法;App 发一条消息);没接上(单测、单机)= 只有本机。
 */
export type OtherMachines = {
  devices(): Promise<Array<{ deviceId: string; label: string; online: boolean; thisMachine: boolean }>>;
  isThisDevice(deviceId: string): Promise<boolean>;
  /** The account's device rows as they are (one per build of a computer), this one marked. */
  deviceRows(): Promise<Device[]>;
  /** The owner's folders on this machine mounted on one group (identity.list_my_mounts), in the order they were made. */
  groupFolders(chatId: string, expectedOwner?: string): Promise<string[]>;
  /** What the sandbox rule answers to a new agent in one group, asked as the agent starting it, else as the owner. */
  newAgentPolicy(chatId: string, startingAgentId: string | null): Promise<'allow' | 'confirm'>;
  appSpawn(app: { extensionId: string; extensionName: string }, deviceId: string, action: AppSpawnAction): Promise<{ agentId: string }>;
  /**
   * 别的机器上的会话(界面那份列表的整行);够不着的报在 unreached。`since` 之前就离线的机器不报,null = 都报。
   * 同一台几秒内问过就用那一次的;`fresh` = 现问。
   */
  sessions(since: string | null, options?: { fresh?: boolean }): Promise<{
    sessions: Array<{ deviceId: string; label: string; session: SessionpageSessionSummary }>;
    unreached: UnreachedMachine[];
  }>;
  /** The machine one session is on: the first machine to list it (the rest are not waited for); null when none does. */
  sessionHome(sessionId: string): Promise<{
    found: { deviceId: string; label: string; session: SessionpageSessionSummary } | null;
    unreached: UnreachedMachine[];
  }>;
  archive(deviceId: string, sessionId: string, removeSocialIdentity?: boolean): Promise<void>;
  /** 这台机器上的一个 App 给别的机器上的一条会话发消息(`agents:control:all-machines`)。 */
  appMessage(app: { extensionId: string; extensionName: string }, deviceId: string, sessionId: string, text: string, how: AppMessageOptions): Promise<AppMessageReceipt>;
  /** 这台机器上的一个 App 读别的机器上一条会话的一页对话(`agents:history:all-machines`):那台机器答的 `ExtensionAgentHistoryPage`。 */
  appHistory(app: { extensionId: string; extensionName: string }, deviceId: string, sessionId: string, before?: number): Promise<unknown>;
  /** 这台机器上一个 App 的页面让别的机器做它的一个跟着会话机器的动词(页面所在的会话在那台机器上)。 */
  appCall(app: { extensionId: string; extensionName: string }, deviceId: string, action: AppCallAction): Promise<unknown>;
  /** Puts an App installed here on another of the person's computers (app-on-agent-computer.ts). */
  appPut(app: { extensionId: string; extensionName: string }, deviceId: string, action: AppPutAction): Promise<unknown>;
  appBundle(app: { extensionId: string; extensionName: string }, deviceId: string, action: AppBundleAction): Promise<AppBundlePart>;
  /** API 82 One script the person approved, fed to `bash -s`: here (`null`), on a `device:<id>` reached over SSH, or on `ssh:<name>`. */
  runScript(on: string | null, script: string): Promise<AppScriptRun>;
};
