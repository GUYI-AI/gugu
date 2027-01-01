import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { jsonlRecords } from '../token-log-file';
import { timestampMs, type LineReader, type TokenLogReader } from './types';

/**
 * Antigravity:`<GEMINI_HOME>/antigravity-{cli,acp}/brain/<sessionId>/.system_generated/logs/transcript_full.jsonl`。
 *
 * 用量在做完的 `PLANNER_RESPONSE` 步骤上:input_tokens(不含缓存)· cache_read_tokens · cache_write_tokens(可无)·
 * output_tokens(含思考)· model。老版本的步骤没有计数字段,不产条目。同一步会重写多遍,以最后一次为准。
 *
 * 键是「步骤序号 + 请求标识 `response_id`」,复制到别的记录里的步骤只算一次。`agy acp` 分叉出的记录只写自己的步骤(1.6.7 实测)。
 * 没有 `response_id` 的步骤按「序号 + 时间戳(只到整秒)+ 计数」认副本。
 */

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const antigravityLines: LineReader = {
  rewrites: (entry) => entry.key.slice(0, entry.key.indexOf(':')),
  initialState: () => null,
  mayCarryUsage: (line) => line.includes('"PLANNER_RESPONSE"'),
  readLine(row) {
    const { type, status, step_index: step, input_tokens: input, output_tokens: output, cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite = 0, response_id: response, model } = row;
    const ts = timestampMs(row.created_at);
    if (type !== 'PLANNER_RESPONSE' || status !== 'DONE' || ts === null || !count(step)) return null;
    // 少任何一个计数就整步不记:没报缓存读和缓存读为 0,在用量页上分不开。
    if (!count(input) || !count(output) || !count(cacheRead) || !count(cacheWrite)) return null;
    if (input + output + cacheRead + cacheWrite === 0) return null;
    const request = typeof response === 'string' && response ? response : `${ts}:${input}:${output}:${cacheRead}`;
    return { key: `${step}:${request}`, ts, model: typeof model === 'string' && model ? model : 'unknown', input, output, cacheRead, cacheWrite };
  },
};

export const antigravityTokenReader: TokenLogReader = {
  provider: 'antigravity',
  roots: ({ root, env }) => [...new Set([env.GEMINI_HOME, join(root, '.gemini')].filter((path): path is string => !!path))],
  read: jsonlRecords(antigravityLines),

  async locate(roots, providerSessionIds) {
    const found = new Map<string, string[]>();
    for (const id of providerSessionIds) {
      if (!UUID.test(id)) continue;
      for (const root of roots) {
        for (const product of ['antigravity-cli', 'antigravity-acp']) {
          const path = join(root, product, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
          if (await stat(path).then((info) => info.isFile(), () => false)) found.set(id, [...found.get(id) ?? [], path]);
        }
      }
    }
    return found;
  },
};
