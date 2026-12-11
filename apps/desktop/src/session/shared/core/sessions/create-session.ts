import type { Session } from '@shared/core/sessions/sessions';
import type { DependencyInstallError } from '@gugu/session-core/deps/runtime/types';
import type { NewSessionConfig } from '@shared/core/sessions/new-session-config';
import type { WorkspaceConfig } from '@shared/core/workspaces/workspace-config';

export type SessionBootstrapStatus =
  | { status: 'ready' }
  | { status: 'bootstrapping' }
  | { status: 'error'; message: string }
  | { status: 'not-started' };

/**
 * 新建一条会话。会话的 id 就是 `sessionConfig.initialSession.id`:建会话一定带着它的首轮会话,
 * 不存在「先有一个空壳、再往里放会话」。
 */
export type CreateSessionParams = {
  projectId: string;
  /** Typed, versioned creation payload (title, issue link, the conversation to start). */
  sessionConfig: NewSessionConfig;
  /** Typed, versioned workspace configuration (git setup + workspace location). */
  workspaceConfig: WorkspaceConfig;
  /** Set when an automation run creates the session; kept on the session row. */
  automationRunId?: string;
  /** The group it is born in (「在群里新建 Agent」): its identity joins it when first minted, as `session_spawn`'s `chat_id`. */
  birthGroup?: BirthGroup;
  /** The expert its agent is born carrying (the new-agent page's expert picker): put on when its identity is first minted. */
  birthExpert?: BirthExpert;
};

/**
 * The group an agent is born in, and how it takes its seat there. A task agent (a new task from a chat, a child an agent
 * spawns into a chat) joins without a join notice; an agent pulled in on purpose
 * (「新建 Agent」 from a group's members, an App's agent) joins with the notice. Both sit active.
 */
export type BirthGroup = {
  chatId: string; asTask: boolean; folder?: { deviceId: string; path: string };
  /**
   * The creator saw the chat full (its members, as this device last read them, reach its limit). The chat is then asked
   * before anything is created; otherwise it answers while the creation goes on. Its own answer decides either way.
   */
  seenFull?: true;
};

type BirthConfig = { birthChatId?: string; birthJoinAnnounced?: true; birthFolder?: BirthGroup['folder'] };

/** A birth group as its session row keeps it, so the first mint finds it after a restart too. */
export function birthGroupConfig(group: BirthGroup | undefined): BirthConfig {
  return group ? { birthChatId: group.chatId, ...(group.folder && { birthFolder: group.folder }), ...(group.asTask ? {} : { birthJoinAnnounced: true as const }) } : {};
}

export function birthGroupOfConfig(config: BirthConfig | null | undefined): BirthGroup | null {
  return config?.birthChatId ? { chatId: config.birthChatId, asTask: !config.birthJoinAnnounced, ...(config.birthFolder && { folder: config.birthFolder }) } : null;
}

/** An expert (identity.experts) an agent is born carrying; with `teamId`, as that team's lead or one of its members. */
export type BirthExpert = { expertId: string; teamId?: string };

type BirthExpertConfig = { birthExpert?: BirthExpert };

export function birthExpertConfig(expert: BirthExpert | undefined): BirthExpertConfig {
  return expert ? { birthExpert: { expertId: expert.expertId, ...(expert.teamId && { teamId: expert.teamId }) } } : {};
}

export function birthExpertOfConfig(config: BirthExpertConfig | null | undefined): BirthExpert | null {
  return config?.birthExpert?.expertId ? config.birthExpert : null;
}

export type CreateSessionError =
  | { type: 'project-not-found' }
  /**
   * @@@5173 引擎此刻起不来,所以这条任务**没有被创建** —— 库里一行都没写。
   * `reason` 决定指路:`updating` = 正在被替换,自己会好,让用户稍后重试;
   * `missing` = 真没装,给安装引导。两者指向相反的方向,❌ 别合成一种。
   */
  | {
      type: 'harness-unavailable';
      reason: 'updating' | 'missing' | 'install-failed';
      providerId: string;
      harnessName: string;
      /** 解析器自己的诊断原文(查过的位置),逐字保留、永不翻译。 */
      detail: string;
      /** install-failed: the installer's typed error, worded by the renderer in the UI language. */
      installError?: DependencyInstallError;
    }
  | { type: 'provision-failed'; message: string }
  | { type: 'provision-timeout'; timeoutMs: number; step?: string };

export type CreateSessionSuccess = {
  session: Session;
};

export type ProvisionSessionResult = {
  path: string;
  workspaceId: string;
};

export type ProvisionWorkspaceError =
  | { type: 'no-intent' }
  | { type: 'missing-workspace' }
  | { type: 'workspace-folder-missing'; path: string }
  | { type: 'setup-failed'; stepKind: string; stepErrorType: string; message?: string };
