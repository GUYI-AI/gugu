import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import Database from 'better-sqlite3';

import type { NormalizedEvent, NormalizedToolStatus } from '../../acp/reducer/normalized-event';

import type { RecordBoundary, RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import {
  boundaryEntry,
  asRecord,
  parseJson,
  type SessionRecordSourceOptions,
  toolCallStart,
  toolCallResult,
  toolKindTable,
  failedBoundary,
  REASONING_MESSAGE_ID,
} from './shared';
import { SqlitePollSource, openSessionDb } from './sqlite-db';


type MessageRow = { id: string; time_created: number; time_updated: number; data: string };
type PartRow = {
  id: string;
  message_id: string;
  time_created: number;
  time_updated: number;
  data: string;
};

/** 一个 part 上一次发出去的样子。用来判"这次轮询它变了没有"。 */
type PartState = {
  /** 已经发出去的文本长度（text / reasoning 用）。 */
  emittedText: string;
  /** 已经发出去的整份 data，原样比对；没变就不发第二遍。 */
  signature: string;
  /** 这个 part 已经发过几条 event —— 进 key 的后缀，保证同一份内容重发时 key 不冲突。 */
  emissions: number;
};

export function createOpencodeSqliteSource(
  locator: SessionRecordLocator,
  options?: SessionRecordSourceOptions
): SessionRecordSource {
  return new OpencodeSqliteSource(locator, options);
}

class OpencodeSqliteSource extends SqlitePollSource<SessionRecordLocator> {
  private roles = new Map<string, 'user' | 'assistant'>();
  private parts = new Map<string, PartState>();
  private watermark = 0;
  /** The session's `revert` marker as last read (raw JSON text); a change means the visible conversation changed. */
  private revertMarker: string | null = null;
  /** What that marker hides: the reverted messages, and the reverted parts of the message it cuts inside. */
  private hidden = { messages: new Set<string>(), parts: new Set<string>() };
  /** 「这一批读完之后要整份重来」。❌ 别在遍历中途直接重来：那会在自己的循环里再跑一遍自己。 */
  private pendingRestart: 'source_replaced' | 'source_unreadable' | null = null;
  private restarting = false;

  /**
   * `locator.agentId` 给了 ⇒ 只读这个 agent 的消息(mimocode 的子 agent 与主 agent 同住一个会话)。
   * part 表没有这一列，经它的消息筛;同一条 select 里筛,part 先于消息行被读到的那种竞态也就不存在。
   */
  private readonly messageFilter: string;
  private readonly partFilter: string;
  private readonly filterArgs: string[];

  constructor(locator: SessionRecordLocator, options?: SessionRecordSourceOptions) {
    super(locator, options, 'opencode');
    const agentId = locator.agentId;
    this.messageFilter = agentId ? ' and agent_id = ?' : '';
    this.partFilter = agentId ? ' and message_id in (select id from message where agent_id = ?)' : '';
    this.filterArgs = agentId ? [agentId] : [];
  }

  /**
   * Which generation of opencode's tables holds this session, by the table it was found in, never by version number:
   * a 1.x database that OpenCode 2.x has opened keeps its 1.x sessions in `session` and adds `session_v2` beside it.
   */
  private generation: 'v1' | 'v2' = 'v1';

  protected open(): { db: Database.Database; dbPath: string } {
    const opened = openSessionDb({
      name: 'opencode',
      dbPaths: [...this.locator.roots, ...channelDbPaths(this.locator.channelDbs)],
      tables: ['session_v2', 'session'],
      sessionId: this.locator.providerSessionId
    });
    this.generation = opened.table === 'session_v2' ? 'v2' : 'v1';
    if (this.generation === 'v2' && this.locator.agentId) {
      throw new Error(`opencode 2.x tables carry no agent_id; cannot read only agent ${this.locator.agentId}`);
    }
    return opened;
  }

  /**
   * One read of the session's rows, as the 1.x `message` / `part` rows the decoder below knows. `since` = the
   * watermark of a tail read; without it, the whole session.
   */
  private select(since?: number): { messages: MessageRow[]; parts: PartRow[] } {
    const db = this.db!;
    const id = this.locator.providerSessionId;
    if (this.generation === 'v2') return selectV2(db, id, since);
    const tail = since === undefined ? '' : ' and time_updated >= ?';
    const tailArgs = since === undefined ? [] : [since];
    const messages = db.prepare(
      'select id, time_created, time_updated, data from message ' +
        `where session_id = ?${tail}${this.messageFilter} order by time_created, id`
    ).all(id, ...tailArgs, ...this.filterArgs) as MessageRow[];
    const parts = db.prepare(
      'select id, message_id, time_created, time_updated, data from part ' +
        `where session_id = ?${tail}${this.partFilter} ` +
        `order by ${since === undefined ? '' : 'time_updated, '}time_created, id`
    ).all(id, ...tailArgs, ...this.filterArgs) as PartRow[];
    return { messages, parts };
  }

  protected read(first: boolean): void {
    if (first) {
      this.readAll();
      return;
    }
    // A revert (`POST /session/{id}/revert`, TUI `/undo`) only sets the marker; its rows go on the next prompt.
    // Either change alters what the conversation is, so the whole reading starts over.
    if (this.readRevertMarker() !== this.revertMarker) {
      this.restart('source_replaced');
      return;
    }
    // `>=` 而不是 `>`:同一毫秒里写进来的行会被 `>` 整批漏掉，而「漏掉的那条正好是最后一条」
    // 在界面上就是永远差最后一句。重复读回来的行由 signature 挡住，代价只是一次字符串比对。
    const { messages, parts } = this.select(this.watermark);
    this.absorb(messages, parts);
  }

  /**
   * 整份重来：清空自己的记忆再从头读一遍。
   *
   * 契约里 onReset 的意思是"timeline 换 epoch 并整份重读"，而"整份重读"的活在源这一侧 ——
   * 只喊 onReset 不清 `parts`，下一次全量读会被 signature 全部挡回去，
   * 订阅者拿到的是一条**空**时间线。
   */
  private restart(reason: 'source_replaced' | 'source_unreadable'): void {
    this.roles.clear();
    this.parts.clear();
    this.watermark = 0;
    this.events?.onReset(reason);
    this.restarting = true;
    try {
      this.readAll();
    } finally {
      this.restarting = false;
    }
  }

  private readAll(): void {
    const { messages, parts } = this.select();
    this.revertMarker = this.readRevertMarker();
    this.hidden = hiddenByRevert(this.revertMarker, messages, parts);
    this.absorb(messages, parts);
  }

  private readRevertMarker(): string | null {
    // The column is the one opencode itself writes; a database without it has never been reverted.
    const table = this.generation === 'v2' ? 'session_v2' : 'session';
    this.hasRevertColumn ??= (this.db!.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).some(column => column.name === 'revert');
    if (!this.hasRevertColumn) return null;
    const row = this.db!.prepare(`select revert from ${table} where id = ?`).get(this.locator.providerSessionId) as { revert?: string | null } | undefined;
    return row?.revert ?? null;
  }
  private hasRevertColumn: boolean | undefined;

  private absorb(allMessages: MessageRow[], allParts: PartRow[]): void {
    if (!this.events) return;
    const messages = allMessages.filter(row => !this.hidden.messages.has(row.id));
    const parts = allParts.filter(row => !this.hidden.parts.has(row.id) && !this.hidden.messages.has(row.message_id));
    let bad = 0;
    /** 这一批里了结了的 assistant 消息：messageId → 它的边界。 */
    const completed = new Map<string, Settled>();
    for (const row of messages) {
      this.watermark = Math.max(this.watermark, row.time_updated);
      const data = parseJson(row.data);
      if (!data) {
        bad += 1;
        continue;
      }
      const role = data.role;
      if (role === 'user' || role === 'assistant') this.roles.set(row.id, role);
      // 一条 assistant 消息写上 `time.completed` 或 `error` = 这一轮了结了。
      // ⚠️ 边界不能就地推：它必须排在这条消息**自己那些 part 之后**，否则会把还在写的那一轮提前关掉。
      const done = role === 'assistant' ? settledOf(data) : null;
      if (done !== null) completed.set(row.id, done);
    }

    const entries: RecordEntry[] = [];
    /** messageId → 它最后一条 part 在 entries 里的下标。边界插在这之后。 */
    const lastPartIndex = new Map<string, number>();
    for (const row of parts) {
      this.watermark = Math.max(this.watermark, row.time_updated);
      const data = parseJson(row.data);
      if (!data) {
        bad += 1;
        continue;
      }
      const decoded = this.decodePart(row, data);
      if (decoded) {
        entries.push(decoded);
        lastPartIndex.set(row.message_id, entries.length - 1);
      }
    }
    const ordered = withBoundaries(entries, lastPartIndex, completed);
    if (ordered.length > 0) this.events.onEntries(ordered);
    if (bad > 0) this.warn('opencode 的 data 列里有无法解析的 JSON，已跳过', { count: bad });

    const restart = this.pendingRestart;
    this.pendingRestart = null;
    if (restart && !this.restarting) this.restart(restart);
  }

  /**
   * 取这条 part 归属消息的角色。
   *
   * 缓存里没有就**当场补一次查询**：两条 select 之间新写进来的 part 会先于它的 message 行
   * 被读到，那时缓存是空的。缺省成 assistant 的话，用户自己说的话会被永久标成 agent 说的 ——
   * 而 signature 挡着不会重发，下一轮也纠不回来。
   */
  private roleOf(messageId: string): 'user' | 'assistant' | null {
    const cached = this.roles.get(messageId);
    if (cached) return cached;
    if (!this.db) return null;
    const role = this.generation === 'v2'
      ? (this.db.prepare('select type from session_message where id = ?').get(messageId) as { type?: string } | undefined)?.type
      : (() => {
          const row = this.db!.prepare('select data from message where id = ?').get(messageId) as { data: string } | undefined;
          return row ? parseJson(row.data)?.role : undefined;
        })();
    if (role !== 'user' && role !== 'assistant') return null;
    this.roles.set(messageId, role);
    return role;
  }

  private decodePart(row: PartRow, data: Record<string, unknown>): RecordEntry | null {
    const signature = row.data;
    const prior = this.parts.get(row.id);
    if (prior && prior.signature === signature) return null; // 没变，别重发

    const type = data.type;
    if (type === 'text' || type === 'reasoning') {
      return this.decodeStreamedText(row, data, type, prior, signature);
    }
    if (type === 'tool') {
      return this.decodeTool(row, data, prior, signature);
    }
    // step-start / step-finish 这类是计费与分段的账，不是会话内容。
    this.parts.set(row.id, { emittedText: '', signature, emissions: prior?.emissions ?? 0 });
    return null;
  }

  /**
   * 流式文本按**增量**发，不按全文发。
   *
   * reducer 对同一个 messageId 的消息是**追加**语义（item-fold 里 `msg.text + event.text`），
   * 所以把长大的全文再发一遍等于把前半段说两遍。这里只发新长出来的那一截。
   * 文本不再是旧文本的前缀 ⇒ 内容被改写过（回滚、重生成），增量无从表达，只能整份重来。
   */
  private decodeStreamedText(
    row: PartRow,
    data: Record<string, unknown>,
    type: 'text' | 'reasoning',
    prior: PartState | undefined,
    signature: string
  ): RecordEntry | null {
    // harness 替人塞进对话的字(技能清单、附件展开),不是谁说的话;opencode 自己的界面也跳过它们
    // (session-ui `message-part.tsx`、app `dialog-fork.tsx`)。mimocode 每轮都塞一段技能清单。
    if (data.synthetic === true || data.ignored === true) {
      this.parts.set(row.id, { emittedText: '', signature, emissions: prior?.emissions ?? 0 });
      return null;
    }
    const text = typeof data.text === 'string' ? data.text : '';
    const emitted = prior?.emittedText ?? '';
    if (text === emitted) {
      this.parts.set(row.id, { emittedText: emitted, signature, emissions: prior?.emissions ?? 0 });
      return null;
    }
    if (!text.startsWith(emitted)) {
      this.pendingRestart = 'source_replaced';
      return null;
    }
    const delta = text.slice(emitted.length);
    if (delta.length === 0) return null;

    const emissions = prior?.emissions ?? 0;
    const key = emissions === 0 ? `opencode:${row.id}` : `opencode:${row.id}#${emissions}`;
    this.parts.set(row.id, { emittedText: text, signature, emissions: emissions + 1 });

    // The agent's own message ids, as its ACP agent streams them live: the agent's text by its message id, so the
    // record's copy of a turn shares them with the runtime's (`identityKeys`, `HostPrompts.nameOf`). Its reasoning goes by
    // part id (opencode 1.19.6 `handlePartDelta`) or by message id (opencode 1.18.25, MiMo Code 0.1.13, Kilo Code): the
    // part keeps its own id and names its message beside it (`REASONING_MESSAGE_ID`). ACP never sees the person's message
    // id; their parts keep their own.
    const event: NormalizedEvent = type === 'reasoning'
      ? { kind: 'thinking', messageId: row.id, text: delta, _meta: { [REASONING_MESSAGE_ID]: row.message_id } }
      : this.roleOf(row.message_id) === 'user'
        ? { kind: 'message', role: 'user', messageId: `opencode:${row.id}`, text: delta }
        : { kind: 'message', role: 'assistant', messageId: row.message_id, text: delta };
    return { key, at: row.time_created, event };
  }

  private decodeTool(
    row: PartRow,
    data: Record<string, unknown>,
    prior: PartState | undefined,
    signature: string
  ): RecordEntry | null {
    const callId = typeof data.callID === 'string' ? data.callID : row.id;
    const tool = typeof data.tool === 'string' ? data.tool : 'tool';
    const state = asRecord(data.state);
    const status = mapToolStatus(state?.status);
    const output = status === 'failed' ? state?.error : state?.output;
    const hasAttachments = Array.isArray(state?.attachments) && state.attachments.length > 0;
    const result = hasAttachments ? { output, attachments: state.attachments, metadata: state.metadata } : output;
    // Replace an earlier text projection when a later observation includes attachments.
    const displayed = hasAttachments ? JSON.stringify(result, null, 2) : output;


    const emissions = prior?.emissions ?? 0;
    const key = emissions === 0 ? `opencode:${row.id}` : `opencode:${row.id}#${emissions}`;
    this.parts.set(row.id, { emittedText: '', signature, emissions: emissions + 1 });

    // Pending starts with empty input; later observations must carry the completed arguments.
    const resultEvent = toolCallResult(callId, status, {
      rawInput: state?.input,
      ...(result !== undefined && (hasAttachments || typeof result !== 'string') ? { rawOutput: result } : {}),
      ...(typeof displayed === 'string' ? { text: displayed } : {}),
    });
    const event: NormalizedEvent = emissions === 0
      ? {
          ...toolCallStart(callId, tool, opencodeToolKind(tool), state?.input), status,
          ...(resultEvent.rawOutput != null ? { rawOutput: resultEvent.rawOutput } : {}),
          ...(resultEvent.outputText != null ? { outputText: resultEvent.outputText } : {}),
        }
      : resultEvent;
    return { key, at: row.time_created, event };
  }
}

type Settled = { at?: number; boundary: RecordBoundary };

/**
 * 一条 assistant 消息是不是这一轮的结尾。
 *
 * opencode 的一轮是好几条 assistant 消息(每一步一条),每条都盖完成戳 `time.completed`;
 * 只看完成戳会把一句话切成好几轮。还要接着干的那一步写 `finish: tool-calls`,不是结尾。
 * 出错的消息是终态(mimocode 有一部分出错消息不盖完成戳,mac1 真库 APIError 7 行里 2 行):
 * `MessageAbortedError` 是打断，其余是失败。
 */
function settledOf(data: Record<string, unknown>): Settled | null {
  const value = asRecord(data.time)?.completed;
  const at = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const stamp = at !== undefined ? { at } : {};
  const error = asRecord(data.error);
  if (error) {
    const said = asRecord(error.data);
    return { ...stamp, boundary: error.name === 'MessageAbortedError' ? { kind: 'turn_aborted' } : failedBoundary(said?.message, said?.statusCode) };
  }
  if (at === undefined || data.finish === 'tool-calls') return null;
  return { ...stamp, boundary: { kind: 'turn_end', stopReason: data.finish === 'length' ? 'max_tokens' : 'end_turn' } };
}

/**
 * 把边界插进内容流：每条已完成消息的边界紧跟它最后一条 part。
 *
 * ⚠️ 一律追加到批尾是**不行**的：首轮整份读会把整个会话装进一批，那样所有边界都排在
 * 最后一条 part 之后 —— 第一条关掉的是最后一轮，剩下的成了空操作，中间那些轮的结局就丢了。
 * 这一批里没有任何 part 的已完成消息（它的 part 在更早一批里读过了，或者它压根没有 part:
 * 2.x 里请求被拒的那条 assistant 消息就只有一个 error）按它了结的时刻排：紧跟本批里不晚于它的最后一条内容；
 * 没有时刻的排在批尾。一律排批尾会让它关掉同一批里后来那一轮。
 */
function withBoundaries(
  entries: RecordEntry[],
  lastPartIndex: Map<string, number>,
  completed: Map<string, Settled>
): RecordEntry[] {
  if (completed.size === 0) return entries;
  type Item = Settled & { messageId: string };
  const afterIndex = new Map<number, Item[]>();
  const trailing: Item[] = [];
  for (const [messageId, settled] of completed) {
    const item = { messageId, ...settled };
    const index = lastPartIndex.get(messageId);
    if (index === undefined) {
      trailing.push(item);
      continue;
    }
    const bucket = afterIndex.get(index);
    if (bucket) bucket.push(item);
    else afterIndex.set(index, [item]);
  }
  const boundaryOf = (item: Item): RecordEntry => boundaryEntry(`opencode:${item.messageId}`, item.at, item.boundary);
  const before: Item[] = [];
  const atEnd: Item[] = [];
  for (const item of trailing) {
    const at = item.at;
    if (at === undefined) {
      atEnd.push(item);
      continue;
    }
    const index = entries.findLastIndex(entry => entry.at !== undefined && entry.at <= at);
    if (index < 0) {
      before.push(item);
      continue;
    }
    const bucket = afterIndex.get(index);
    if (bucket) bucket.push(item);
    else afterIndex.set(index, [item]);
  }
  const out: RecordEntry[] = before.map(boundaryOf);
  for (let i = 0; i < entries.length; i += 1) {
    out.push(entries[i]);
    for (const item of afterIndex.get(i) ?? []) out.push(boundaryOf(item));
  }
  for (const item of atEnd) out.push(boundaryOf(item));
  return out;
}

/**
 * The user inputs OpenCode holds for this 2.x session: delivered ones (`session_message`) and ones still waiting in its
 * inbox (`session_inbox`), with the ids they were submitted under (`msg_gugu_<id>` for what the terminal's plugin
 * submitted). One read.
 */
export function readOpenCodeUserInputs(locator: SessionRecordLocator): { id: string; text: string }[] {
  const { db, table } = openSessionDb({
    name: 'opencode',
    dbPaths: [...locator.roots, ...channelDbPaths(locator.channelDbs)],
    tables: ['session_v2', 'session'],
    sessionId: locator.providerSessionId,
  });
  try {
    // A 1.x session's inputs are not read here: saying nothing is there would be a claim this read cannot make.
    if (table !== 'session_v2') throw new Error('an OpenCode 1.x session is not read for native inputs');
    const id = locator.providerSessionId;
    // One statement, so one snapshot: OpenCode moves an input from its inbox to its messages in one transaction, and two
    // reads could see it in neither (gone from the inbox by the second read, not yet in the messages at the first).
    const rows = db.prepare(
      "select id, data as body from session_message where session_id = ? and type = 'user' "
        + "union all select id, payload as body from session_inbox where session_id = ? and type = 'user'"
    ).all(id, id) as { id: string; body: string }[];
    return rows.map((row) => {
      const body = parseJson(row.body);
      return { id: row.id, text: body && typeof body.text === 'string' ? body.text : '' };
    });
  } finally {
    db.close();
  }
}

/** 目录里按通道分的库 `<app>-<通道>.db`(不含 `-wal` / `-shm`)。目录不在就是没有。 */
function channelDbPaths(channelDbs: SessionRecordLocator['channelDbs']): string[] {
  if (!channelDbs) return [];
  const prefix = `${channelDbs.app}-`;
  return channelDbs.dirs.flatMap((dir) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names.filter((name) => name.startsWith(prefix) && name.endsWith('.db')).sort().map((name) => join(dir, name));
  });
}

function mapToolStatus(status: unknown): NormalizedToolStatus {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'error':
    case 'failed':
      return 'failed';
    case 'running':
      return 'in_progress';
    default:
      return 'pending';
  }
}

/** opencode 的工具名是小写动词。名单外一律 'other'，理由同 claude 侧。 */
const opencodeToolKind = toolKindTable({ read: ['read'], edit: ['edit', 'write', 'patch'], execute: ['bash', 'shell'], search: ['grep', 'glob', 'list'], fetch: ['webfetch'] });

/**
 * What opencode's revert marker takes out of the conversation, the way its own `SessionRevert.cleanup` will delete it
 * (1.19.5): every message from `messageID` on, or with `partID` every message after it plus that message's parts from
 * `partID` on. Until that cleanup runs on the next prompt the rows are still there; they are not the conversation.
 */
function hiddenByRevert(marker: string | null, messages: MessageRow[], parts: PartRow[]) {
  const hidden = { messages: new Set<string>(), parts: new Set<string>() };
  const revert = marker ? asRecord(parseJson(marker)) : null;
  const messageId = typeof revert?.messageID === 'string' ? revert.messageID : null;
  if (!messageId) return hidden;
  const at = messages.findIndex(row => row.id === messageId);
  if (at < 0) return hidden;
  const partId = typeof revert?.partID === 'string' ? revert.partID : null;
  for (const row of messages.slice(at + (partId ? 1 : 0))) hidden.messages.add(row.id);
  if (partId) {
    const own = parts.filter(row => row.message_id === messageId);
    const cut = own.findIndex(row => row.id === partId);
    if (cut >= 0) for (const row of own.slice(cut)) hidden.parts.add(row.id);
  }
  return hidden;
}

type V2MessageRow = { id: string; type: string; time_created: number; time_updated: number; data: string };
type V2PartRow = { message_id: string; ordinal: number; type: string; call_id: string | null; time_created: number; time_updated: number; data: string };

/**
 * OpenCode 2.x (`@opencode/cli`) rows, read as the 1.x rows the decoder knows. Shapes as 2.4.3 writes them
 * (gpu2 2026-12-01, `opencode acp` and `opencode run`):
 * - `session_message.type` is the role (`user` / `assistant`; also `idle` and others, which are not conversation).
 *   The person's words are on the message itself (`data.text`), not in a part.
 * - `session_part` has no id: it is (`message_id`, `ordinal`). ACP streams reasoning as `<message id>:reasoning:<n>`,
 *   so that is the part's id here too; the record then shares ids with the live stream, as on 1.x.
 * - a tool part says `id` / `name` and keeps its output as `state.content` text blocks.
 * - an error is `{ type, message, status }` on the assistant message.
 * - a session 2.x migrated from the 1.x tables (2.4.3, first run on a 1.x database: `session_v2.version` is the 1.x
 *   version) keeps each message's parts inline in `data.content`, in order, and has no `session_part` rows. The same
 *   session stays in the 1.x `session` table; the 2.x copy is the one 2.x continues, so that is the one read.
 */
function selectV2(db: Database.Database, sessionId: string, since?: number): { messages: MessageRow[]; parts: PartRow[] } {
  const tail = since === undefined ? '' : ' and time_updated >= ?';
  const args = since === undefined ? [sessionId] : [sessionId, since];
  const rows = db.prepare(
    'select id, type, time_created, time_updated, data from session_message ' +
      `where session_id = ? and type in ('user', 'assistant')${tail} order by seq`
  ).all(...args) as V2MessageRow[];
  const v2Parts = db.prepare(
    'select message_id, ordinal, type, call_id, time_created, time_updated, data from session_part ' +
      `where session_id = ?${tail} order by time_created, message_id, ordinal`
  ).all(...args) as V2PartRow[];
  const messages: MessageRow[] = [];
  const parts: PartRow[] = [];
  const withPartRows = new Set(v2Parts.map(row => row.message_id));
  for (const row of rows) {
    const data = parseJson(row.data);
    messages.push({ ...row, data: data ? JSON.stringify(v1MessageData(row.type, data)) : row.data });
    if (row.type === 'user' && data && typeof data.text === 'string') {
      parts.push({
        id: `${row.id}:text:user`, message_id: row.id, time_created: row.time_created, time_updated: row.time_updated,
        data: JSON.stringify({ type: 'text', text: data.text }),
      });
    }
    // Migrated from 1.x: the parts are inline. A message with part rows of its own is read from those.
    const inline = data && Array.isArray(data.content) && !withPartRows.has(row.id) ? data.content : [];
    inline.forEach((value: unknown, ordinal: number) => {
      const part = asRecord(value);
      const type = typeof part?.type === 'string' ? part.type : null;
      if (!part || !type) return;
      v2Parts.push({
        message_id: row.id, ordinal, type, call_id: typeof part.id === 'string' ? part.id : null,
        time_created: row.time_created, time_updated: row.time_updated, data: JSON.stringify(part),
      });
    });
  }
  for (const row of v2Parts) {
    const data = parseJson(row.data);
    parts.push({
      id: `${row.message_id}:${row.type}:${row.ordinal}`, message_id: row.message_id,
      time_created: row.time_created, time_updated: row.time_updated,
      data: data ? JSON.stringify(row.type === 'tool' ? v1ToolData(row, data) : data) : row.data,
    });
  }
  // The person's message sits before the agent's parts of the same turn, as its time says.
  const key = since === undefined ? (row: PartRow) => row.time_created : (row: PartRow) => row.time_updated;
  parts.sort((a, b) => key(a) - key(b) || a.time_created - b.time_created);
  return { messages, parts };
}

function v1MessageData(type: string, data: Record<string, unknown>): Record<string, unknown> {
  const error = asRecord(data.error);
  if (!error) return { ...data, role: type };
  const name = typeof error.type === 'string' && /abort/i.test(error.type) ? 'MessageAbortedError' : error.type;
  return { ...data, role: type, error: { name, data: { message: error.message, statusCode: error.status } } };
}

function v1ToolData(row: V2PartRow, data: Record<string, unknown>): Record<string, unknown> {
  const state = asRecord(data.state);
  const content = Array.isArray(state?.content) ? state.content : [];
  const text = content
    .map(block => asRecord(block))
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block!.text as string)
    .join('\n');
  const error = state?.error;
  return {
    type: 'tool',
    callID: typeof data.id === 'string' ? data.id : row.call_id ?? undefined,
    tool: data.name,
    state: {
      ...state,
      ...(content.length > 0 ? { output: text } : {}),
      ...(error !== undefined ? { error: typeof error === 'string' ? error : asRecord(error)?.message ?? JSON.stringify(error) } : {}),
    },
  };
}
