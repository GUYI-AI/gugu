import type { ActivityAction } from '../../activity/actions';
import type { MessagePreviewEntry, MessagePreviewProjection } from '@gugu/session-core/session-record/message-preview';
import type { SessionSummary } from '@gugu/session-core/acp';
import type { AgentStatus, AgentStatusDetail } from '@gugu/core/shared/agentStatus';
import type { sessions } from '@main/db/schema';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import type { SessionMessageThen } from '@gugu/core/local/agent/deliveryEnvelope';
import type { AgentScheduleAction } from '../../automations/agent-schedules';
import type { SessionModel } from '../session-model-fact';

export type SessionCallerContext = {
  sessionId: string;
  projectId: string;
  workspaceId: string;
  /** Set by the native bridge for a view which borrows another session's management context. */
  executionSelf?: false;
};

export type SessionAction =
  | { action: 'list_harnesses' }
  | { action: 'list_models'; harness?: string; transport?: SessionRuntime; force?: boolean; output_modalities?: string }
  | {
      action: 'spawn';
      prompt: string;
      /** From the host, for a sandboxed caller, never from the agent: refuses a group the caller is not in now. */
      requireSeat?: (chatId: string) => Promise<unknown>;
      source_link?: string;
      title?: string;
      /** The child's working directory on this machine, in one of its group's folders; absent = the caller's when it is one, else the group's only one. */
      cwd?: string;
      parent_session_id?: string | null;
      transport?: SessionRuntime;
      /** Canonical plugin id returned by session_list_harnesses. */
      harness?: string;
      /** A model id returned by session_list_models — `platform:<id>` for a Gugu model, otherwise harness-native. */
      model?: string;
      thinking?: string;
      /** Run the child in the sandbox. A sandboxed caller's child always is; absent = that harness's default for new sessions. */
      sandbox?: boolean;
      /** A group of the owner's the child is born in — joined once its identity is minted (persisted on the session row); absent = its parent's tree's group (spawnTreeHome). */
      chat_id?: string;
    }
  | { action: 'ask_user'; questions: Array<{ question: string; header?: string; options: Array<{ label: string; description?: string }>; multi_select?: boolean }>; source_link?: string }
  | { action: 'children'; session_id?: string; metadata_only?: boolean }
  | { action: 'get_many'; session_ids: string[] }
  | {
      action: 'message';
      delivery_id?: string; delivery_at?: string; // Host-owned durable retry identity; not a model tool argument.
      /** Internal account-outbox receipt; one destination only. Never generated again during retry. */
      client_message_id?: string;
      client_message_at?: string;
      /** Bare conversation ids, already decoded from `session:` typed entries at the host boundary. */
      session_ids: string[];
      text: string;
      source_link?: string;
      /**
       * Absent: into the current turn where the harness can take it. `queue`: after this turn, as the next one.
       * `defer`: not now — sent the ordinary way the moment the target next starts working (at once if it already is).
       */
      delivery?: 'queue' | 'defer';
      /** With `queue` / `defer`: a still-waiting message of the same key from the same sender is replaced. */
      key?: string;
      /** The sender's own word on what it does after this message — shown on the envelope, never acted on. */
      then?: SessionMessageThen;
      /** `msg:<uuid>` of a delivery the sender is answering — shown on the envelope, not looked up. */
      reply_to_message_id?: string;
    }
  /** `app_tab` with a path (摩擦单 F122): open the file with that App — the tab must claim it. */
  | { action: 'open_in_tab'; path: string; app_tab?: string; intent: 'preview' | 'pinned' }
  | { action: 'open_in_tab'; url: string; intent: 'preview' | 'pinned' }
  | { action: 'open_in_tab'; app_tab: string; phone?: true; intent: 'preview' | 'pinned' }
  | { action: 'get'; session_id?: string }
  | { action: 'stop'; session_id: string }
  | { action: 'archive'; session_id: string; with_children?: boolean; remove_social_identity?: boolean }
  /** `parent_session_id` null = 不挂在谁下面(根会话)。两个 id 都已在宿主边界解成裸 id。 */
  | { action: 'set_parent'; session_id: string; parent_session_id: string | null }
  /** #7221 schedule_*:建只给自己;看与取消可指名主人的另一条会话(agent-schedules.ts)。 */
  | AgentScheduleAction
  | ActivityAction
  /** session_search: what was said in this machine's sessions, as the search panel finds it. */
  | { action: 'session_search'; query: string; limit?: number };

export type SessionSnapshot = {
  session_id: string;
  source_links?: readonly string[];
  spawned_by_session_id: string | null;
  /** 派它的会话在另一台机器上时,那台机器。 */
  spawned_by_device_id?: string;
  parent_session_id: string | null;
  /** 父级的远端祖先暂时够不着,与 session_set_parent 同一条回执。 */
  not_reached?: string[];
  /** The chat the session was created in (sessionBornInChatId); null = in no chat. */
  chat_id: string | null;
  /**
   * session_get only: whether this session's agent holds a seat in chat_id (birthChatSeat). Being created in a chat does
   * not seat it there: the join can wait for approval or fail, and then `chat_join_failure` says why.
   */
  chat_membership?: 'member' | 'unconfirmed';
  chat_join_failure?: string;
  title: string;
  provider_id: string;
  /** Panel (acp) or terminal (pty). Reported explicitly so a caller never has to infer the shape from
   *  whether `runtime` happens to be null — an ACP session missing from the runtime looks the same. */
  transport: SessionRuntime;
  /**
   * core 词表的基础态(spec agent-status-vocabulary:idle / working / needs_user / error),`null` = 这条会话还没有状态源;
   * 运行时这一轴压在上面:还在起动是 `starting`,ACP 报 lost 是 `error`。已归档压过一切,是 `archived`。
   */
  status: AgentStatus | 'starting' | 'archived' | 'offline' | null;
  /** #4366 派 agent 的一方不必再做第二次发现步骤就能说出 child 跑在哪个模型上。见 `SessionModel`。 */
  model: SessionModel;
  /** 附属态(spec agent-status-vocabulary):在跑是一轮在飞还是只剩后台,在等你是等批准 / 回答 / 计划 / 对话框。 */
  detail: AgentStatusDetail | null;
  /** Why its start failed: it stays, and what it was sent runs once it starts, so do not send that again or spawn another. */
  start_failure?: string;
  /** 会话页侧栏里置顶了没有(本机任务库 `sessions.is_pinned`,侧栏读的同一列)。 */
  pinned: boolean;
  /** 最近一次交互(`last_interacted_at`,侧栏排序用的同一列);列表按它倒序。 */
  last_active_at: string | null;
  /** The existing local sessions.created_at, not the start of the last turn. */
  created_at?: string;
  /** ACP live summary. Always null for a pty session, which has no ACP session to summarize. */
  runtime: SessionSummary | null;
  message_route?: SessionMessageRoute;
  /** 近况(session_get 带;session_children 由工具层对返回的那一页逐行走 get):见 `sessionPreview`。 */
  preview?: SessionPreview;
};

export type SessionPreview =
  | (Omit<MessagePreviewProjection, 'entries'> & { entries: Array<Omit<MessagePreviewEntry, 'id'>> })
  | { error: { code: string; message: string } };

/**
 * spawn 回执里那句「跟这条新 child 的对话该落在哪」——机器可读，交到 caller 手上的时刻**正是**它
 * 决定怎么跟 child 说话的那一刻。
 *
 * 它此前只有一种形状（`session_message`），于是父子全部对话从群里消失（#4566：owner 真机四个 child 全部私发 parent，
 * 群里 exact 0）。所以这里有两种形状，由一个事实分派：**child 生在哪个群里**（session_spawn 的 chat_id）。
 */
export type SessionMessageRoute =
  /** 生在群里：对话属于那个群，child 用它自己的 typed session 地址点名。 */
  | { tool: 'message_send'; chat_id: string; to_user_ids: [string] }
  /** 不在任何群里：没有可见的落点，点对点仍是唯一去处。桌面的 session_spawn 不再产生它（spawnTreeHome）；手机本机起的 agent 还是这一种。 */
  | { tool: 'session_message'; to: [string] };

export type SessionRow = typeof sessions.$inferSelect;

/** 信封 `from` 那两格:发信会话的地址与名字。本机发起方从行上读,别的机器上的发起方由请求带来。 */
export type EnvelopeSender = { sessionId: string; title: string | null };

/** 这一句投递的字节(由 message id 与原话):发信方的信封。会话发的是上面那个;App 发的由 App 那一侧给。 */
export type DeliveryEnvelope = (messageId: string, text: string) => string;

/** Why a session stops: a person, the idle reclaimer, or a restart for new configuration (no stop barrier). */
export type SessionStopReason = 'user-stop' | 'idle-reap' | 'version-switch';
