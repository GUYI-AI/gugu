import { computed, makeAutoObservable, observable, onBecomeObserved, onBecomeUnobserved, type IComputedValue } from 'mobx';
import { buildSessionTree, type SessionTreeNode } from '@renderer/features/sessions/session-tree';
import { type ProjectStore } from '@renderer/features/projects/stores/project';
import type { ProjectManagerStore } from '@renderer/features/projects/stores/project-manager';
import { pageSessions } from '@renderer/features/sessions/page-sessions-order';
import type { Snapshottable } from '@renderer/lib/stores/snapshottable';
import { sidebarFolds, type SidebarFold } from './sidebar-folds';
import type { SidebarSnapshot } from '@shared/view-state';
import type { JoinedGroup } from '@/lib/sidebarJoinedGroups';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { isRetiredAssistantAgent, isRetiredAssistantSession, launchedByRetiredAssistant } from '@gugu/core/shared/retiredAssistant';
import { sessionStatusLook } from '@/lib/agents/sessionAgentStatus';
import type { AgentStatusView } from '@gugu/core/shared/agentStatus';
import type { AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation';
import { sessionPresentation } from '@/lib/agent-wait/watch-status';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { sidebarStateGroup, type SidebarStateGroup } from './session-groups';
import { compareAgentEntries } from './chat-agents';

/**
 * behavior session-page「键盘导航」: a station of the keyboard navigation — the New task entry or a conversation.
 * Section titles and state-group titles are not stations.
 */
export type SidebarNavNode =
  | { kind: 'new-session' }
  | { kind: 'conversation'; projectId: string; sessionId: string };

type SidebarSessionEntry = {
  id: string;
  projectId: string;
  sessionId: string;
  parentSessionId?: string | null;
  isPinned: boolean;
  time: number;
  group: SidebarStateGroup | null;
  presentation?: AgentStatusPresentation | null;
  /** The host's read bit: a read failure stays in its group but leaves the counts (isNeedsYou). */
  unseen: boolean;
  hostOnline?: boolean;
  /** Raw addressing name; components decide how to display it. */
  title: string;
  createdAt?: string;
  /** #2599 the conversation its agent was created from: the group it lives in (chat-agents). */
  bornInChatId?: string | null;
};

/** #6264 侧栏要知道的机器读数(由 remoteHostsStore 注入;不注入 = 全是本机,单测默认如此)。 */
type SidebarMachines = {
  machineOf(projectId: string): string | null;
  label(deviceId: string): string | null;
  homeDir(deviceId: string): string | null;
  /**
   * 那台机器上有哪些会话(会话目录,与手机同一份)。别的机器上的行只读它,❌ 读挂载的项目:列出不挂载,
   * 打开就先画上次的样子。`live` 只说明目录连接；Agent 工作态由共享 presence 提供。
   */
  sessionsOf?(deviceId: string): { sessions: readonly SessionpageSessionSummary[]; live: boolean };
  /** 同一份目录里的一条(按会话 id)。 */
  session?(deviceId: string, conversationId: string): SessionpageSessionSummary | null;
  /** #7199 这台是不是个人助理住的那台。 */
  isCloudComputer?(deviceId: string): boolean;
  /** 那台机器此刻连着。 */
  connected?(deviceId: string): boolean;
  /** Every other machine's listed sessions (its directory, or its heartbeat digest while not linked), with the machine. */
  listed?(): readonly { deviceId: string; summary: SessionpageSessionSummary }[];
};

/** 一条别的机器上的会话(侧栏远程行画它)。 */
export type RemoteSidebarSession = { summary: SessionpageSessionSummary; live: boolean };

/** 这台机器上挂着的一条会话画成什么:与列出的会话同一个 `taskPresentation`。 */
export function mountedSessionPresentation(
  session: { data: { id: string }; status: AgentStatusView['status'] | null; detail: AgentStatusView['detail']; seen: boolean },
  agentUserId = sessionAgentBindings.bindingFor(session.data.id)?.agentUserId,
): AgentStatusPresentation | null {
  return sessionStatusLook({ agentUserId, reading: session.status ? { status: session.status, detail: session.detail } : null, unseen: !session.seen, hostOnline: true });
}

export class SidebarStore implements Snapshottable<SidebarSnapshot> {
  sessionOrderByProject: Record<string, string[]> = {};
  /** Persisted manual "Show more" state: the fold key. */
  idleExpandedProjectIds = observable.set<string>();
  /** Persisted disclosure state for parent/child conversation trees. */
  expandedSessionIds = observable.set<string>();
  /**
   * 指针压到会话行上时,这一行要不要就地变成它的 agent 名字(#5818)。设置
   * `interface.showLeftSidebarAgentNameOnHover` 的镜像,由 left-sidebar 同步进来:
   * ❌ 不在每一行里各调一次设置 hook(侧栏是几十行的场面)。
   */
  agentNameOnHoverEnabled = true;
  /**
   * #6264 项目在哪台机器、那台机器叫什么、主目录在哪。由机器那边注入(remoteHostsStore.start),
   * 排版逻辑因此能脱离桥单测。
   */
  machines: SidebarMachines | null = null;
  /** 拼在一屏的几组(这屏那边注入,screen-layout-actions;不注入 = 没有组,单测默认如此)。 */
  joinedGroups: readonly JoinedGroup[] = [];
  /**
   * #7199 个人助理是谁(它的 agent id,壳按库里的标记认出来、由 left-sidebar 同步进来;没有 = null)。
   * owner:「它不应该生活在任务区」—— 它自己的会话不进这里的任何列表;它派出来的照常在,行上标「助理发起」。
   */
  retiredAssistantId: string | null = null;
  constructor(private readonly projectManager: ProjectManagerStore) {
    makeAutoObservable<SidebarStore, 'remoteEntryById' | 'projectManager'>(this, {
      remoteEntryById: false,
      projectManager: false,
      machines: observable.ref,
      joinedGroups: observable.ref,
      idleExpandedProjectIds: false,
      expandedSessionIds: false,
    });
  }

  /**
   * My sessions on every machine, as one tree: an agent on another machine can hang under a session on this one, and the
   * other way round (owner 2026-10-01). `entries` = all of them, a family following its root, newest first.
   */
  get placement(): {
    entries: readonly SidebarSessionEntry[];
    nodeById: ReadonlyMap<string, SessionTreeNode<SidebarSessionEntry>>;
  } {
    const projects = this.projectManager.projects;
    // A machine this computer is not linked to: its projects never enter the project table, so its listing names them.
    const listedOnly = new Map<string, string>();
    for (const { deviceId, summary } of this.machines?.listed?.() ?? []) {
      if (!projects.has(summary.projectId) && this.machines?.machineOf(summary.projectId) === deviceId) listedOnly.set(summary.projectId, deviceId);
    }
    const forest = buildSessionTree([
      ...[...projects.values()].flatMap((project) => this.projectSessionEntries(project)),
      ...[...listedOnly].flatMap(([projectId, machine]) => this.remoteEntries(projectId, machine)),
    ]);
    const entries: SidebarSessionEntry[] = [];
    const nodeById = new Map<string, SessionTreeNode<SidebarSessionEntry>>();
    const index = (node: SessionTreeNode<SidebarSessionEntry>) => {
      nodeById.set(node.item.id, node);
      entries.push(node.item);
      for (const child of node.children) index(child);
    };
    for (const root of forest) index(root);
    entries.sort(compareAgentEntries);
    return { entries, nodeById };
  }

  setJoinedGroups(groups: readonly JoinedGroup[]): void {
    this.joinedGroups = groups;
  }

  /** 这条会话此刻挂在谁下面(侧栏建树的那条边);根 / 侧栏里没有 = null。 */
  parentOf(sessionId: string): string | null {
    return this.placement.nodeById.get(sessionId)?.item.parentSessionId ?? null;
  }

  /** `sessionId` 就是 `ancestorId`,或挂在它下面(往上走父会话那条边):把 ancestor 挂到它下面会成环。 */
  isWithin(sessionId: string, ancestorId: string): boolean {
    const seen = new Set<string>();
    for (let at: string | null = sessionId; at && !seen.has(at); at = this.parentOf(at)) {
      if (at === ancestorId) return true;
      seen.add(at);
    }
    return false;
  }

  /**
   * #2548 top-level tasks outside every group, newest first, with the 咕咕 identity their session drives (null = none:
   * never driven, or an engine that cannot be addressed). The one list draws such a task as its agent's conversation once
   * that conversation is in the chat list, and as a row of its own until then (withoutAgentDm, sidebarTaskLines), so a new
   * agent's row never leaves the list while its conversation is still on the way. A task born in a group is drawn there
   * (chat-agents) unless its group was dissolved. This machine's identities not read yet = none, rather than rows about to move.
   */
  standaloneSessions(displaced: (chatId: string, agentId: string | null) => boolean): { projectId: string; sessionId: string; agentUserId: string | null; time: number; title: string; presentation?: AgentStatusPresentation | null }[] {
    if (!sessionAgentBindings.isLoaded) return [];
    return this.placement.entries
      .filter((entry) => !entry.parentSessionId)
      .flatMap(({ projectId, id, time, bornInChatId, title, presentation }) => {
        const agentUserId = sessionAgentBindings.bindingFor(id)?.agentUserId ?? this.remoteSession(projectId, id)?.summary.agent?.userId ?? null;
        return bornInChatId && !displaced(bornInChatId, agentUserId) ? [] : [{ projectId, sessionId: id, time, agentUserId, title, presentation }];
      });
  }

  /** Conversation entries of a project's visible tasks, newest interaction first. */
  private projectSessionEntries(project: ProjectStore): SidebarSessionEntry[] {
    const machine = this.machines?.machineOf(project.id) ?? null;
    if (machine) return this.remoteEntries(project.id, machine);
    if (!project.mountedProject) return [];
    const sessions = Array.from(project.mountedProject.sessionManager.sessions.values()).filter(
      (t) =>
        !t.data.automationRunId && (t.state === 'unregistered' || !t.data.archivedAt)
    );
    const entries: SidebarSessionEntry[] = [];
    for (const page of sessions) {
      const sessionId = page.data.id;
      for (const session of pageSessions(page)) {
        if (isRetiredAssistantAgent(sessionAgentBindings.bindingFor(session.data.id)?.agentUserId, this.retiredAssistantId)) continue;
        entries.push({
          id: session.data.id,
          projectId: project.id,
          sessionId,
          parentSessionId: session.data.parentSessionId,
          isPinned: session.data.isPinned === true,
          time: session.data.lastInteractedAt
            ? new Date(session.data.lastInteractedAt).getTime()
            : 0,
          group: sidebarStateGroup(mountedSessionPresentation(session)),
          presentation: mountedSessionPresentation(session),
          unseen: !session.seen,
          title: session.data.title,
          createdAt: session.data.createdAt,
          bornInChatId: session.data.bornInChatId ?? null,
        });
      }
    }
    entries.sort(compareAgentEntries);
    return entries;
  }

  setRetiredAssistantId(id: string | null): void {
    this.retiredAssistantId = id;
  }

  /** Remote task entries exclude the assistant's own identity; delegated children remain tasks. */
  private remoteEntries(projectId: string, machine: string): SidebarSessionEntry[] {
    const listed = this.machines?.sessionsOf?.(machine);
    if (!listed) return [];
    const entries: SidebarSessionEntry[] = [];
    for (const session of listed.sessions) {
      if (session.projectId !== projectId) continue;
      const entry = this.remoteEntry(machine, projectId, session.conversationId);
      if (entry) entries.push(entry);
    }
    entries.sort(compareAgentEntries);
    return entries;
  }

  // @@@entry-by-id — 一条远程会话的条目只由它自己的目录行、它那个 agent 的 presence 与那台机器的连接派生,
  // 按 id 各一个 computed:一次 presence 推送只重算那个 agent 的那几条,别的条目原样(同一个对象)交回列表。
  // 表里只放此刻有人在看的那几个:被观察时放进来,没人看了(会话从目录里没了、机器换了、侧栏不在了)就拿掉 ——
  // ❌ 只加不删:用得越久表越大。只被命令式读一次的那个从不进表,读完即弃。
  private readonly remoteEntryById = new Map<string, IComputedValue<SidebarSessionEntry | null>>();

  private remoteEntry(machine: string, projectId: string, conversationId: string): SidebarSessionEntry | null {
    const key = `${machine}\u0000${projectId}\u0000${conversationId}`;
    let derived = this.remoteEntryById.get(key);
    if (!derived) {
      derived = computed(() => {
        const listed = this.remoteSession(projectId, conversationId);
        if (!listed) return null;
        const { summary: session, live } = listed;
        const agentId = session.agent?.userId ?? sessionAgentBindings.bindingFor(session.conversationId)?.agentUserId;
        // Direct-link freshness only governs access; identified agents share presence with avatars.
        const presentation = sessionPresentation(session, live, agentId);
        return {
          id: session.conversationId,
          projectId,
          sessionId: session.conversationId,
          parentSessionId: session.parentConversationId ?? null,
          isPinned: session.isPinned === true,
          time: session.lastInteractedAt ? new Date(session.lastInteractedAt).getTime() : 0,
          group: sidebarStateGroup(presentation),
          presentation,
          unseen: session.unseen === true,
          hostOnline: this.machines?.connected?.(machine) ?? live,
          title: session.title,
          bornInChatId: session.bornInChatId ?? null,
        };
      });
      const own = derived;
      onBecomeObserved(own, () => this.remoteEntryById.set(key, own));
      onBecomeUnobserved(own, () => {
        if (this.remoteEntryById.get(key) === own) this.remoteEntryById.delete(key);
      });
    }
    return derived.get();
  }

  /** #7199 这条会话是不是个人助理派出来的(父会话 / 由谁派的,一路往上有它自己的那条)。 */
  launchedByAssistant(projectId: string, sessionId: string): boolean {
    const assistantId = this.retiredAssistantId;
    const machine = this.machines?.machineOf(projectId) ?? null;
    if (!assistantId || !machine) return false;
    const sessions = this.machines?.sessionsOf?.(machine)?.sessions ?? [];
    const byId = new Map(sessions.map((session) => [session.conversationId, session]));
    return launchedByRetiredAssistant(
      sessionId,
      (id) => {
        const session = byId.get(id);
        return session?.parentConversationId ?? session?.spawnedByConversationId ?? null;
      },
      (id) => {
        const session = byId.get(id);
        return !!session && isRetiredAssistantSession(session, assistantId);
      }
    );
  }

  /** 别的机器上的这条会话在目录里的那一行(行组件在会话还没挂载时画它);本机会话 / 目录里没有 = null。 */
  remoteSession(projectId: string, sessionId: string): RemoteSidebarSession | null {
    const machine = this.machines?.machineOf(projectId) ?? null;
    if (!machine) return null;
    const summary = this.machines?.session?.(machine, sessionId) ?? null;
    if (!summary || summary.projectId !== projectId) return null;
    const agentId = summary.agent?.userId ?? sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
    return isRetiredAssistantAgent(agentId, this.retiredAssistantId) ? null : { summary, live: this.machines?.sessionsOf?.(machine).live ?? false };
  }

  toggleIdleExpanded(foldKey: string): void {
    if (this.idleExpandedProjectIds.has(foldKey)) {
      this.idleExpandedProjectIds.delete(foldKey);
    } else {
      this.idleExpandedProjectIds.add(foldKey);
    }
  }

  toggleSessionExpanded(sessionId: string): void {
    if (this.expandedSessionIds.has(sessionId)) {
      this.expandedSessionIds.delete(sessionId);
    } else {
      this.expandedSessionIds.add(sessionId);
    }
  }

  /** 把这些父会话展开(已展开的不动)。打开一个子会话时用,侧栏里看得见它(#2630)。 */
  expandSessions(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.expandedSessionIds.add(sessionId);
  }

  setAgentNameOnHoverEnabled(enabled: boolean): void {
    this.agentNameOnHoverEnabled = enabled;
  }

  get snapshot(): SidebarSnapshot {
    return {
      expandedSessionIds: [...this.expandedSessionIds],
      idleExpandedProjectIds: [...this.idleExpandedProjectIds],
      folds: [...sidebarFolds],
      sessionOrderByProject: { ...this.sessionOrderByProject },
    };
  }

  forgetAccount(): void {
    this.expandedSessionIds.clear();
    this.idleExpandedProjectIds.clear();
    sidebarFolds.clear();
    this.sessionOrderByProject = {};
  }

  restoreSnapshot(snapshot: Partial<SidebarSnapshot>): void {
    if (snapshot.expandedSessionIds !== undefined) {
      this.expandedSessionIds.replace(snapshot.expandedSessionIds);
    }
    if (snapshot.idleExpandedProjectIds !== undefined) {
      this.idleExpandedProjectIds.replace(snapshot.idleExpandedProjectIds);
    }
    if (snapshot.folds !== undefined) {
      sidebarFolds.replace(snapshot.folds as SidebarFold[]);
    }
    if (snapshot.sessionOrderByProject !== undefined) {
      this.sessionOrderByProject = { ...snapshot.sessionOrderByProject };
    }
    // Blobs written by the old desktop sidebar still carry its section folds and 项目 | 对话 layout (pinnedCollapsed,
    // projectsCollapsed, sessionsCollapsed, chatsCollapsed, listLayout, listPage) and a sessionSortBy no list ever
    // read, and the project rows' expandedProjectIds / projectOrder: nothing reads them any more.
  }
}
