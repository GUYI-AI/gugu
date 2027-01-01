import { stat } from 'node:fs/promises';
import Database from 'better-sqlite3';
import { OPENCODE_TABLES } from '@gugu/session-core/session-record/opencode-store';
import { TOKEN_CACHE_VERSION } from '../token-cache-version';
import type { TokenEntry, TokenLogReader } from './types';

/**
 * OpenCode 把用量记在自己的 sqlite 库里,和会话时间线读的是同一份(表与通道库见 `opencode-store.ts`)。只读打开,
 * 只取咕咕会话(连同它的子 agent 会话)里回复的时间和五个计数,❌ 别的列和别的表。
 *
 * `tokens.input` 不含缓存,`tokens.output` 不含 reasoning。分叉与 2.x 迁移会把回复换个 id 复制一份 ⇒
 * 键是「创建时刻 + 计数」,不用消息 id。
 */

type Row = { session: string; ts: number; input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };

/**
 * 一代表上的一次查询,查完所有会话(参数:会话 id 的 JSON 数组)。两处 `cross join` 把连接顺序钉成
 * 「从咕咕会话出发走索引」:交给规划器,它会为每个会话扫整张消息表(500 个会话要一分钟)。
 */
export function repliesQuery({ sessions, messages, reply }: (typeof OPENCODE_TABLES)[keyof typeof OPENCODE_TABLES]): string {
  const count = (field: string) => `coalesce(json_extract(m.data, '$.tokens.${field}'), 0)`;
  return `
    with recursive own(session, id) as (
      select id, id from ${sessions} where id in (select value from json_each(?))
      union select own.session, child.id from own cross join ${sessions} child on child.parent_id = own.id
    )
    select own.session as session, coalesce(json_extract(m.data, '$.time.created'), m.time_created) as ts,
      ${count('input')} as input, ${count('output')} as output, ${count('reasoning')} as reasoning,
      ${count('cache.read')} as cacheRead, ${count('cache.write')} as cacheWrite
    from own cross join ${messages} m on m.session_id = own.id
    where json_valid(m.data) and ${reply('m')}`;
}

function readReplies(path: string, sessionIds: readonly string[]): TokenEntry[] {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").pluck().all() as string[]);
    const entries: TokenEntry[] = [];
    for (const generation of Object.values(OPENCODE_TABLES)) {
      if (!tables.has(generation.sessions) || !tables.has(generation.messages)) continue;
      for (const row of db.prepare(repliesQuery(generation)).iterate(JSON.stringify(sessionIds)) as Iterable<Row>) {
        const { session, ts, input, output, reasoning, cacheRead, cacheWrite } = row;
        if (input + output + reasoning + cacheRead + cacheWrite === 0) continue;
        entries.push({ key: `${ts}:${input}:${output}:${reasoning}:${cacheRead}:${cacheWrite}`, session, ts, model: 'unknown',
          input, output: output + reasoning, cacheRead, cacheWrite });
      }
    }
    return entries;
  } finally {
    db.close();
  }
}

export const opencodeTokenReader: TokenLogReader = {
  provider: 'opencode',

  // 根就是库文件;哪个库装着哪条会话由查询自己说。
  async locate(roots, providerSessionIds) {
    const databases: string[] = [];
    for (const path of new Set(roots)) {
      if (await stat(path).then((info) => info.isFile(), () => false)) databases.push(path);
    }
    return new Map([...providerSessionIds].map((id) => [id, databases]));
  },

  // 库走 WAL,主文件的大小和时间说明不了有没有新行 ⇒ 每次都查。
  async read(path, known, { providerSessionIds }) {
    const entries = readReplies(path, providerSessionIds);
    if (known && JSON.stringify(known.parsed.entries) === JSON.stringify(entries)) return known;
    return { size: 0, mtimeMs: 0, parsed: { v: TOKEN_CACHE_VERSION, offset: 0, state: null, entries } };
  },
};
