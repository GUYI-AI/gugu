import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRecordLocator } from '../contract';

/** OpenCode's tables by generation, newest first (a 1.x database that 2.x has opened has both), and which rows are replies. */
export const OPENCODE_TABLES = {
  v2: { sessions: 'session_v2', messages: 'session_message', reply: (message: string) => `${message}.type = 'assistant'` },
  v1: { sessions: 'session', messages: 'message', reply: (message: string) => `json_extract(${message}.data, '$.role') = 'assistant'` },
} as const;

/** 目录里按通道分的库 `<app>-<通道>.db`(不含 `-wal` / `-shm`)。目录不在就是没有。 */
export function channelDbPaths(channelDbs: SessionRecordLocator['channelDbs']): string[] {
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
