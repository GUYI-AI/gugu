import type { AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation';
import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';
import type { ChatAgentCounts } from '@/lib/innerSidebarBridge';
import { buildSessionTree, type SessionTreeNode } from '@renderer/features/sessions/session-tree';
import { needsYouCount, sidebarStateGroup } from './session-groups';
import { summarizeSessionBranches, type SessionBranchSummary } from './sidebar-session-branch';

// #2548 内层侧栏的「智能体」(群里也这么写,owner 11-12):**住在**这个群里的我的会话(这台电脑与连着的机器上的,即侧栏里那些),
// 别人的智能体 ❌ 列在这里(它们在聊天和成员面板里)。
// #2599 住在哪按「在哪建的」定,❌ 按它此刻是哪些群的成员:成员关系一对多、随时在变,只在那个群里多一个成员。

/** 侧栏里我的一条会话,外加它背后的那个咕咕身份(会话 → agent 的绑定,sessionAgentBindings)。 */
export type ChatAgentEntry = {
  id: string;
  projectId: string;
  parentSessionId?: string | null;
  /** 最后交互时间(会话的 lastInteractedAt,毫秒;0 = 没有),新的在前。 */
  time: number;
  /** 建这条会话的时刻:还没交互过的按它排(同 chatActivityAt)。别的机器上的会话不报它。 */
  createdAt?: string;
  presentation?: AgentStatusPresentation | null;
  /** 没有 = 这条会话还没有咕咕身份,不在任何对话的成员名单里。 */
  agentUserId?: string;
  /** #2599 从哪个对话里建出来的(SessionpageSessionSummary.bornInChatId);null / 缺席 = 不是或不知道。 */
  bornInChatId?: string | null;
  /** 做完了还没看(宿主的已读位);「需要你」的计数也读它(needsYouCount)。 */
  unseen?: boolean;
  hostOnline?: boolean;
};

/**
 * 一个对话里哪些会话算「我的智能体」(#2599 住在这里的),按顶层会话定:在这个群或它的话题里创建的会话住在这个群。
 * 只是这个群成员的 ❌ 算(它住在别处,在这里只是成员)。子会话跟着父会话走(#2548「forks stay under their parent」)。
 */
export type ChatAgentScope = {
  /** 这个对话或它的一个话题(建在这里的 agent 住这里)。 */
  bornHere: (chatId: string) => boolean;
};

function livesIn(entry: ChatAgentEntry, scope: ChatAgentScope): boolean {
  const birth = entry.bornInChatId;
  return !!birth && scope.bornHere(birth);
}

/**
 * 侧栏里我的会话的先后 = 智能体的那一种次序(compareByRecentActivity):最后交互新的在前,没交互过的按建的时刻,同一刻按 id。
 * 侧栏各处给会话排序都读它,❌ 各写一份 `b.time - a.time`(没交互过的全是 0,就落回谁先列出来)。
 */
export function compareAgentEntries(a: Pick<ChatAgentEntry, 'id' | 'time' | 'createdAt'>, b: Pick<ChatAgentEntry, 'id' | 'time' | 'createdAt'>): number {
  const stamp = (entry: typeof a) => ({ id: entry.id, activityMs: entry.time || activityMs(null, entry.createdAt) });
  return compareByRecentActivity(stamp(a), stamp(b));
}

export function myAgentsInChat<T extends ChatAgentEntry>(entries: readonly T[], scope: ChatAgentScope): T[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const decided = new Map<string, boolean>();
  // 按根定:父会话不在这一份里(另一台没连上的机器上)时,它自己就是根。
  const lives = (entry: T): boolean => {
    const known = decided.get(entry.id);
    if (known !== undefined) return known;
    decided.set(entry.id, false); // 父子成环(坏数据)时停下,❌ 无限递归
    const parent = entry.parentSessionId ? byId.get(entry.parentSessionId) : undefined;
    const answer = parent ? lives(parent) : livesIn(entry, scope);
    decided.set(entry.id, answer);
    return answer;
  };
  return entries.filter(lives);
}

/**
 * 「其他群加入」(owner 12-05):我在别处建好、又拉进这个群的智能体 —— 它的 agent 是这个群的成员,但它不住这里(#2599 住在哪按在哪建的定)。
 * 按成员定:agent 是这个群成员的会话才列,一个子会话被拉进来也列(它的 agent 就是成员)。❌ 带上没被拉进来的子会话(owner 12-06):
 * 它们的 agent 不是这个群的成员,住在建它的地方。父子都是成员时子挂在父下(shuxue 12-19):按原来的祖先链挂到离它最近的、也是成员的
 * 那一代(中间那代不在群里就跳过);祖先都不在群里的单独一行。树、展开收起同「我的智能体」(chatAgentSection)。
 * 已经列在「我的智能体」里的(myAgentsInChat,按根定住在这里)不再列。只从我的会话里挑,别人的智能体进不来。
 */
export function myAgentsJoinedChat<T extends ChatAgentEntry>(entries: readonly T[], scope: ChatAgentScope, memberUserIds: ReadonlySet<string>): T[] {
  const livesHere = new Set(myAgentsInChat(entries, scope).map((entry) => entry.id));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const joined = entries.filter((entry) => !livesHere.has(entry.id) && !!entry.agentUserId && memberUserIds.has(entry.agentUserId));
  const joinedIds = new Set(joined.map((entry) => entry.id));
  const nearestJoinedAncestor = (entry: T): string | null => {
    const seen = new Set([entry.id]); // 父子成环(坏数据)时停下
    for (let parent = entry.parentSessionId; parent && !seen.has(parent); parent = byId.get(parent)?.parentSessionId) {
      if (joinedIds.has(parent)) return parent;
      seen.add(parent);
    }
    return null;
  };
  return joined.map((entry) => ({ ...entry, parentSessionId: nearestJoinedAncestor(entry) }));
}

/**
 * #2574 侧栏里我的会话按父子编好(一遍):每条会话、每条会话的子会话(次序同 `entries`)、每个 agent 自己的顶层会话
 * (新的在前)。独立智能体那一列每次渲染都要问「这条会话是谁的」「它下面有谁」,问这一份,❌ 每问一次扫一遍。
 */
export type AgentFamilies<T extends ChatAgentEntry = ChatAgentEntry> = {
  readonly entries: readonly T[];
  readonly byId: ReadonlyMap<string, T>;
  readonly childrenOf: ReadonlyMap<string, readonly T[]>;
  readonly topLevelOf: ReadonlyMap<string, readonly T[]>;
};

export function agentFamilies<T extends ChatAgentEntry>(entries: readonly T[]): AgentFamilies<T> {
  const byId = new Map<string, T>();
  const childrenOf = new Map<string, T[]>();
  const topLevelOf = new Map<string, T[]>();
  const add = (into: Map<string, T[]>, key: string, entry: T) => {
    const list = into.get(key);
    if (list) list.push(entry);
    else into.set(key, [entry]);
  };
  for (const entry of entries) {
    byId.set(entry.id, entry);
    if (entry.parentSessionId) add(childrenOf, entry.parentSessionId, entry);
    else if (entry.agentUserId) add(topLevelOf, entry.agentUserId, entry);
  }
  for (const own of topLevelOf.values()) own.sort(compareAgentEntries);
  return { entries, byId, childrenOf, topLevelOf };
}

/**
 * #2574 一个独立智能体那一列的「智能体」:它的子智能体 —— 父会话是它自己某一条**顶层**会话的那些,连同它们往下的子会话
 * (孙辈照旧收在父会话下:chatAgentSection 按父子成家族)。它挂在别人树下的分身不是它的对话,那下面的 ❌ 算它的。
 */
export function subAgentsOf<T extends ChatAgentEntry>(families: AgentFamilies<T>, agentUserId: string): T[] {
  const found: T[] = [];
  const reached = new Set<string>();
  const queue = (families.topLevelOf.get(agentUserId) ?? []).map((entry) => entry.id);
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of families.childrenOf.get(queue[index]!) ?? []) {
      if (reached.has(child.id)) continue;
      reached.add(child.id);
      found.push(child);
      queue.push(child.id);
    }
  }
  return found;
}

/** 分区头上的数与项目行角上的数:总数,与前台在跑的(同 summarizeSessionBranches:后台 / 定时的 parked 不算在跑)。 */
export function chatAgentCounts(entries: readonly Pick<ChatAgentEntry, 'presentation'>[]): ChatAgentCounts {
  return { total: entries.length, running: entries.filter((entry) => entry.presentation?.tone === 'running').length };
}

/** 分区收起时标题旁那个数:里面需要你的(同项目行那颗点、手机项目头像角标,needsYouCount)。 */
export function chatAgentNeedsYou(entries: readonly ChatAgentEntry[]): number {
  return needsYouCount(entries.map((entry) => ({ presentation: entry.presentation, unseen: entry.unseen === true, hostOnline: entry.hostOnline })));
}

type ChatAgentRow = {
  projectId: string;
  sessionId: string;
  depth: number;
  hasChildren: boolean;
  /** 分支计数那枚药丸(子会话数、其中在跑的)。 */
  summary: SessionBranchSummary;
};

/**
 * 一张平的表最多露几个家族,其余收进「展开显示 (N)」。需要你的 ❌ 收:排在上限之后的也露,接在露出来的后面。
 * 10:提议稿那一屏露 11 行(3 个要你 + 8 个),一列 32px 的行在 800px 高的窗口里摆下话题那五行之后还放得下十来行。
 */
const CHAT_AGENT_LIMIT = 10;

type ChatAgentList = {
  rows: ChatAgentRow[];
  /** 家族数(连收起来的)。 */
  total: number;
  /** 超出上限的家族数(0 = 没有那一行收起行;点开了也照样给,那一行这时读「收起」)。 */
  overflow: number;
};

type ChatAgentDisclosure = {
  /** 展开着的父会话(与侧栏共用 expandedSessionIds)。 */
  expanded: ReadonlySet<string>;
  /** 「展开显示 (N)」点开了。 */
  showAll: boolean;
  /** 此刻在主区打开着的会话(#2630):它所在的家族同需要你的一样 ❌ 收,打开着的会话在这一列里总找得到。 */
  open?: string | null;
};

/**
 * 分区里的行:一张平的表,❌ 组头(#2548 ⑥,刘威:「直接通过状态图标来显示……别单独分栏」)。按根会话最近的动静排,
 * 同会话列表与话题(compareByRecentActivity):最后交互新的在前,没交互过的按建的时刻,同一刻按 id。
 * ❌ 按状态分档、❌ 按置顶:状态只看行尾那几个记号(行组件自己画:橙点要你确认、红点出错、转动的字符在跑、时钟是定时的),
 * 这一列没有「置顶」分区。子会话挂在父会话下(展开着才列出)。
 * 露 CHAT_AGENT_LIMIT 个家族,多出来的收进一行;排在上限之后的需要你的、打开着的会话所在的家族也露
 * (按原来的次序接在后面,收起行少数它们)。
 */
export function chatAgentSection(entries: readonly ChatAgentEntry[], disclosure: ChatAgentDisclosure): ChatAgentList {
  const forest = buildSessionTree(entries);
  const summaries = summarizeSessionBranches(forest);
  const roots = [...forest].sort((a, b) => compareAgentEntries(a.item, b.item));
  const rows: ChatAgentRow[] = [];
  const visit = (node: SessionTreeNode<ChatAgentEntry>, depth: number) => {
    const summary = summaries.get(node.item.id);
    if (!summary) throw new Error(`Session branch summary missing for ${node.item.id}`);
    rows.push({
      projectId: node.item.projectId,
      sessionId: node.item.id,
      depth,
      hasChildren: node.children.length > 0,
      summary,
    });
    if (!disclosure.expanded.has(node.item.id)) return;
    for (const child of node.children) visit(child, depth + 1);
  };
  const holds = (node: SessionTreeNode<ChatAgentEntry>): boolean => node.item.id === disclosure.open || node.children.some(holds);
  const stays = (root: SessionTreeNode<ChatAgentEntry>) => sidebarStateGroup(root.item.presentation ?? null) === 'needs-you' || holds(root);
  const kept = roots.slice(CHAT_AGENT_LIMIT).filter(stays);
  const shown = disclosure.showAll ? roots : [...roots.slice(0, CHAT_AGENT_LIMIT), ...kept];
  for (const root of shown) visit(root, 0);
  return { rows, total: roots.length, overflow: Math.max(0, roots.length - CHAT_AGENT_LIMIT - kept.length) };
}

/**
 * 打开着的会话往上的各层父会话(#2630):会话一打开就把它们展开一次,这一列里看得见它;之后照样能手动收起。
 * 父会话不在这张表里(挂在别处)就停在那一层。
 */
export function openSessionAncestors(entries: readonly ChatAgentEntry[], open: string | null | undefined): string[] {
  if (!open) return [];
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const ancestors: string[] = [];
  const seen = new Set<string>([open]);
  for (let parent = byId.get(open)?.parentSessionId; parent && byId.has(parent) && !seen.has(parent); parent = byId.get(parent)?.parentSessionId) {
    ancestors.push(parent);
    seen.add(parent);
  }
  return ancestors;
}
