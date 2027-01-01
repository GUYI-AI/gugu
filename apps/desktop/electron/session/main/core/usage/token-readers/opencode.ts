import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { TOKEN_CACHE_VERSION } from '../token-cache-version';
import type { TokenEntry, TokenLogReader } from './types';

/**
 * OpenCode 把用量记在自己的 sqlite 库里(1.x:`session` / `message`;2.x:`session_v2` / `session_message`),
 * 和会话时间线读的是同一份库。只读打开,只取咕咕会话(连同它的子 agent 会话)里回复的时间和五个计数,❌ 别的列和别的表。
 *
 * `tokens.input` 不含缓存,`tokens.output` 不含 reasoning。分叉与 2.x 迁移会把回复换个 id 复制一份 ⇒
 * 键是「创建时刻 + 计数」,不用消息 id。
 */

const GENERATIONS = [
  { sessions: 'session', messages: 'message', reply: "json_extract(m.data, '$.role') = 'assistant'" },
  { sessions: 'session_v2', messages: 'session_message', reply: "m.type = 'assistant'" },
] as const;

type Row = { ts: number; input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };

function readReplies(path: string, sessionId: string): TokenEntry[] {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").pluck().all() as string[]);
    const entries = new Map<string, TokenEntry>();
    for (const { sessions, messages, reply } of GENERATIONS) {
      if (!tables.has(sessions) || !tables.has(messages)) continue;
      const count = (field: string) => `coalesce(json_extract(m.data, '$.tokens.${field}'), 0)`;
      const rows = db.prepare(`
        with recursive own(id) as (
          select id from ${sessions} where id = ?
          union select child.id from ${sessions} child join own on child.parent_id = own.id
        )
        select coalesce(json_extract(m.data, '$.time.created'), m.time_created) as ts,
          ${count('input')} as input, ${count('output')} as output, ${count('reasoning')} as reasoning,
          ${count('cache.read')} as cacheRead, ${count('cache.write')} as cacheWrite
        from own join ${messages} m on m.session_id = own.id
        where json_valid(m.data) and ${reply}`).all(sessionId) as Row[];
      for (const { ts, input, output, reasoning, cacheRead, cacheWrite } of rows) {
        if (input + output + reasoning + cacheRead + cacheWrite === 0) continue;
        const key = `${ts}:${input}:${output}:${reasoning}:${cacheRead}:${cacheWrite}`;
        entries.set(key, { key, ts, model: 'unknown', input, output: output + reasoning, cacheRead, cacheWrite });
      }
    }
    return [...entries.values()];
  } finally {
    db.close();
  }
}

/** 候选库,加上同目录里按安装通道分名的 `opencode-<通道>.db`。 */
function databases(roots: readonly string[]): string[] {
  const channel = roots.flatMap((root) => {
    try {
      return readdirSync(dirname(root)).filter((name) => /^opencode-.+\.db$/.test(name)).map((name) => join(dirname(root), name));
    } catch {
      return [];
    }
  });
  return [...new Set([...roots, ...channel])].filter((path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

export const opencodeTokenReader: TokenLogReader = {
  provider: 'opencode',
  roots: ({ records }) => [...records],

  async locate(roots, providerSessionIds) {
    const found = databases(roots);
    return new Map(found.length ? [...providerSessionIds].map((id) => [id, found.map((path) => `${path}#${id}`)]) : []);
  },

  // 库走 WAL,主文件的大小和时间说明不了有没有新行 ⇒ 每次都查。
  async read(key, known, { providerSessionId }) {
    const entries = readReplies(key.slice(0, key.lastIndexOf('#')), providerSessionId);
    if (known && JSON.stringify(known.parsed.entries) === JSON.stringify(entries)) return known;
    return { size: 0, mtimeMs: 0, parsed: { v: TOKEN_CACHE_VERSION, offset: 0, state: null, entries } };
  },
};
