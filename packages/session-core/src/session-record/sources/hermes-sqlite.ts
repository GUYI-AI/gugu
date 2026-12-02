import Database from 'better-sqlite3';

import type { NormalizedEvent } from '../../acp/reducer/normalized-event';

import type { RecordBoundary, RecordEntry, SessionRecordLocator, SessionRecordResume, SessionRecordSource } from '../contract';
import { asRecord, boundaryEntry, type SessionRecordSourceOptions, toolCallStart, toolCallResult, toolKindTable } from './shared';
import { SqlitePollSource, openSessionDb } from './sqlite-db';


type MessageRow = {
  id: number;
  role: string;
  content: string | null;
  tool_call_id: string | null;
  tool_calls: string | null;
  tool_name: string | null;
  timestamp: number;
  finish_reason: string | null;
  reasoning: string | null;
  reasoning_content: string | null;
  display_kind: string | null;
  _compressed_summary: number;
};

/**
 * 看得见的行(Hermes `hermes_state.py` schema 30)。压缩是原地做的(#38763):被总结掉的原行留着
 * `active = 0, compacted = 1`,新插的总结行 `_compressed_summary = 1`;撤回 / 被压缩复制走的原行是
 * `active = 0, compacted = 0`(「人收回了」,Hermes 自己也不再显示)。
 */
const VISIBLE = 'session_id = ? and (active = 1 or compacted = 1) and _compressed_summary = 0';
/** What is read: the visible rows, and each compaction's summary row, read as that compaction (it is not counted in `seen`). */
const READ = 'session_id = ? and (active = 1 or compacted = 1)';
const COLUMNS = 'id, role, content, tool_call_id, tool_calls, tool_name, timestamp, finish_reason, reasoning, reasoning_content, display_kind, _compressed_summary';
const READ_PAGE_ROWS = 500;
// 2: times are whole milliseconds; state saved before that carries fractions.
// 3: a user message's id is its row id (Hermes' own id for it); state saved before that read `hermes:<row>#0`.
const HERMES_RESUME_VERSION = 3;

/** Hermes 自己替人塞进对话的用户行(`tui_gateway/server.py` 的显示投影同样不把它们画成用户说的话)。 */
const SYNTHETIC_USER_KINDS = new Set(['hidden', 'model_switch', 'auto_continue', 'async_delegation_complete']);
const SYNTHETIC_USER_PREFIXES = ['[System:', '[System note: Your previous turn was interrupted mid-run'];

/** 多模态内容的落盘形状:`\0json:` 前缀 + JSON(`SessionDB._encode_content`)。 */
const CONTENT_JSON_PREFIX = '\u0000json:';

/** 这一轮还没收尾时,最后一行是什么 —— 下一句用户话到来、或会话结束时据它判结局。 */
type OpenTurn = { rowId: number; kind: 'user' | 'tool' | 'assistant_tools' | 'assistant_length' };

export function createHermesSqliteSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions): SessionRecordSource {
  return new HermesSqliteSource(locator, options);
}

/**
 * Hermes 的 `state.db`。只读打开 ❌ 走 ACP load(load 会清掉会话行的 `ended_at`)。
 *
 * 行只追加，按 `id` 递增读;回头改的只有两种(撤回、原地压缩),都表现为「已经发出去的行看不见了」,
 * 这时整份重来。
 * ⚠️ 只跟这一个会话 id:Hermes 关掉原地压缩(`compression_in_place: false`)时会另起一个子会话接着写,
 * 那之后的内容这里读不到。
 */
class HermesSqliteSource extends SqlitePollSource<SessionRecordLocator> {
  private watermark = 0;
  /** 已经发出去的可见行数。库里 `id <= watermark` 的可见行比它少 = 有行被收回了。 */
  private seen = 0;
  private openTurn: OpenTurn | null = null;

  constructor(locator: SessionRecordLocator, options?: SessionRecordSourceOptions) {
    super(locator, options, 'hermes');
  }

  protected open(): { db: Database.Database; dbPath: string } {
    return openSessionDb({ name: 'hermes state.db', dbPaths: this.locator.roots, tables: ['sessions'], sessionId: this.locator.providerSessionId });
  }

  /** resume-tail: continue after row `afterId`. A turn cut in half there is matched away by the fill. */
  protected restore(resume: SessionRecordResume): void {
    const data = resume.data as { version?: number; afterId?: number } | undefined;
    if (data?.version !== HERMES_RESUME_VERSION || !Number.isSafeInteger(data.afterId)) return;
    this.watermark = data.afterId!;
    this.seen = (this.db!.prepare(`select count(*) as n from messages where ${VISIBLE} and id <= ?`)
      .get(this.locator.providerSessionId, this.watermark) as { n: number }).n;
    this.openTurn = null;
  }

  /** `position` is a row id (`RecordEntry.position`): the read continues with the rows after it. 0 = from the start. */
  async startingAt(position: number): Promise<SessionRecordResume | null> {
    return position > 0 ? { data: { version: HERMES_RESUME_VERSION, afterId: position }, fingerprint: `hermes:${this.locator.providerSessionId}:${position}` } : null;
  }

  /** `SessionRecordSource.checkAt`: how many of this session's rows are at or before `position`, and the last of them. */
  async checkAt(position: number): Promise<string | null> {
    return this.query((db) => {
      const rows = db.prepare(`select max(id) as id, count(*) as n from messages where ${VISIBLE} and id <= ?`)
        .get(this.locator.providerSessionId, position) as { id: number | null; n: number };
      return `hermes:${rows.id ?? 0}:${rows.n}`;
    });
  }

  /** The database is shared by every Hermes session: this session's own newest row, row count and end. */
  async stamp(): Promise<string | null> {
    return this.query((db) => {
      const rows = db.prepare(`select max(id) as id, count(*) as n from messages where ${VISIBLE}`).get(this.locator.providerSessionId) as { id: number | null; n: number };
      const session = db.prepare('select ended_at from sessions where id = ?').get(this.locator.providerSessionId) as { ended_at: number | null } | undefined;
      return `hermes:${rows.id ?? 0}:${rows.n}:${session?.ended_at ?? ''}`;
    });
  }

  /** A short read-only connection of its own: these are asked before (and apart from) `start`. */
  private query<T>(run: (db: Database.Database) => T): Promise<T> {
    const { db } = this.open();
    try { return Promise.resolve(run(db)); } finally { db.close(); }
  }

  protected read(): void {
    const { n } = this.db!
      .prepare(`select count(*) as n from messages where ${VISIBLE} and id <= ?`)
      .get(this.locator.providerSessionId, this.watermark) as { n: number };
    if (n < this.seen) {
      this.watermark = 0;
      this.seen = 0;
      this.openTurn = null;
      this.events!.onReset('source_replaced');
    }
    this.readNew();
  }

  private readNew(): void {
    // A page at a time: a session's whole history is never one result set (resume-tail).
    const page = this.db!.prepare(`select ${COLUMNS} from messages where ${READ} and id > ? order by id limit ${READ_PAGE_ROWS}`);
    for (;;) {
      const rows = page.all(this.locator.providerSessionId, this.watermark) as MessageRow[];
      const entries: RecordEntry[] = [];
      for (const row of rows) {
        this.watermark = row.id;
        if (!row._compressed_summary) this.seen += 1;
        entries.push(...this.decode(row));
      }
      if (rows.length < READ_PAGE_ROWS) { this.finishNew(entries); return; }
      if (entries.length > 0) this.events!.onEntries(entries);
    }
  }

  private finishNew(entries: RecordEntry[]): void {
    // 会话关了(`ended_at`)还没收尾的那一轮,就停在了它最后一行的形状上。
    if (this.openTurn) {
      const session = this.db!.prepare('select ended_at from sessions where id = ?').get(this.locator.providerSessionId) as
        | { ended_at: number | null }
        | undefined;
      if (session?.ended_at != null) entries.push(this.close(this.openTurn, millis(session.ended_at)));
    }
    if (entries.length > 0) this.events!.onEntries(entries);
  }

  private close(open: OpenTurn, at: number): RecordEntry {
    this.openTurn = null;
    const boundary: RecordBoundary =
      open.kind === 'assistant_length' ? { kind: 'turn_end', stopReason: 'max_tokens' } : { kind: 'turn_aborted' };
    return boundaryEntry(`hermes:${open.rowId}`, at, boundary);
  }

  private decode(row: MessageRow): RecordEntry[] {
    const at = millis(row.timestamp);
    const key = (index: number) => `hermes:${row.id}#${index}`;
    const out: RecordEntry[] = [];
    const push = (event: NormalizedEvent) => out.push({ key: key(out.length), at, position: row.id - 1, event });
    const text = contentText(row.content);

    // The summary an in-place compaction inserts (#38763): that compaction, done, at the point it happened. Hermes keeps
    // no trigger or token counts on the row.
    if (row._compressed_summary) {
      push({ kind: 'compaction', compactionId: `hermes:${row.id}`, status: 'completed', ...(text ? { summary: text } : {}) });
      return out;
    }

    if (row.role === 'user') {
      if (isSyntheticUser(row, text)) return [];
      // 上一轮没收尾就来了下一句用户话 ⇒ 上一轮停在了它最后一行的形状上。
      if (this.openTurn) out.push(this.close(this.openTurn, at));
      // The row id is Hermes' own id for the message: its live answer gives the same one (`userMessageId`).
      if (text) push({ kind: 'message', role: 'user', messageId: String(row.id), text });
      this.openTurn = { rowId: row.id, kind: 'user' };
      return out;
    }

    if (row.role === 'tool') {
      if (row.tool_call_id) {
        push(toolCallResult(row.tool_call_id, 'completed', text ? { text } : {}));
      }
      this.openTurn = { rowId: row.id, kind: 'tool' };
      return out;
    }

    if (row.role !== 'assistant') return [];
    const thought = row.reasoning_content || row.reasoning;
    if (thought) push({ kind: 'thinking', messageId: key(0), text: thought });
    if (text) push({ kind: 'message', role: 'assistant', messageId: key(0), text });
    const calls = toolCallsOf(row.tool_calls);
    for (const call of calls) push(call);
    if (calls.length > 0) {
      this.openTurn = { rowId: row.id, kind: 'assistant_tools' };
      return out;
    }
    // 截断了 Hermes 会自己接着写(插一条 `[System: … truncated …]` 再续),不在这里收尾。
    if (row.finish_reason === 'length') {
      this.openTurn = { rowId: row.id, kind: 'assistant_length' };
      return out;
    }
    this.openTurn = null;
    const boundary = finishedTurnBoundary(row);
    out.push(boundaryEntry(`hermes:${row.id}`, at, boundary));
    return out;
  }
}

function finishedTurnBoundary(row: MessageRow): RecordBoundary {
  // Hermes 自己把 `error` / `agent_error` / `content_filter` 都算作出错(`hermes_state.py` 的 finish_reason 分类);
  // 这里把 `content_filter` 细分成 ACP 的「被拒」(`refusal`),Hermes 的分类里没有这一档。
  return row.finish_reason === 'content_filter'
    ? { kind: 'turn_end', stopReason: 'refusal' }
    : row.finish_reason === 'error' || row.finish_reason === 'agent_error'
      ? { kind: 'turn_failed' }
      : { kind: 'turn_end', stopReason: 'end_turn' };
}

// ─── 映射 ────────────────────────────────────────────────────────────────────

function isSyntheticUser(row: MessageRow, text: string): boolean {
  if (row.display_kind && SYNTHETIC_USER_KINDS.has(row.display_kind)) return true;
  const head = text.trimStart();
  return SYNTHETIC_USER_PREFIXES.some((prefix) => head.startsWith(prefix));
}

/** 字符串原样;多模态(`\0json:` + 片段数组)取其中的文本片段。 */
function contentText(content: string | null): string {
  if (!content) return '';
  if (!content.startsWith(CONTENT_JSON_PREFIX)) return content;
  let parts: unknown;
  try {
    parts = JSON.parse(content.slice(CONTENT_JSON_PREFIX.length));
  } catch {
    return content;
  }
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part: unknown) => (typeof part === 'string' ? part : (asRecord(part)?.text as string | undefined) ?? ''))
    .filter(Boolean)
    .join('\n');
}

/** OpenAI 形状的 `tool_calls`(`[{id, function:{name, arguments}}]`,arguments 是 JSON 字符串)。 */
function toolCallsOf(raw: string | null): NormalizedEvent[] {
  if (!raw) return [];
  let calls: unknown;
  try {
    calls = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((value: unknown): NormalizedEvent[] => {
    const call = asRecord(value);
    const fn = asRecord(call?.function);
    if (typeof call?.id !== 'string') return [];
    const name = typeof fn?.name === 'string' ? fn.name : 'tool';
    let input: unknown = fn?.arguments;
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input);
      } catch {
        // 原样留着字符串
      }
    }
    return [toolCallStart(call.id, name, hermesToolKind(name), input)];
  });
}

/** Hermes 内置工具名 → ACP ToolKind。名单外一律 'other'。 */
const hermesToolKind = toolKindTable({ execute: ['terminal'], read: ['read_file'], edit: ['write_file', 'patch'], search: ['search_files'], fetch: ['web_extract', 'web_search'] });

/** Hermes keeps times as float seconds; record times are whole milliseconds (a history-clear floor turns them into BigInt). */
function millis(seconds: number): number {
  return Math.round(seconds * 1000);
}
