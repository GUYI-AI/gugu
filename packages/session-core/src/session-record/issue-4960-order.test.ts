import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { RECORDS, decodeRecord, handFedSource } from '../../tooling/render-verify/record-ops';
import { InsertPlaces } from './inserts';
import { splitActiveTurn } from './runtime-turn';
import { createSessionTimeline } from './timeline';

const zero = 1796683268287;
const opener = '先调用一次 Bash 执行 sleep 8';
const finalText = '代码评审最常漏掉的是边界情况和错误处理';
const oldAnswer = 'Unrelated earlier run';
const groupReplyId = 'toolu_crow0010';
// Send offsets and messages from the original Linux reproduction with a synthetic account.
const sends = [
  [18561, '@你好，只回复 ok 两个字母。 第十七条 G1：王五问 PR 合了吗'],
  [19415, '@你好，只回复 ok 两个字母。 第十八条 G2：车道 B 说重跑了'],
  [19918, '@你好，只回复 ok 两个字母。 第十九条 G3：张三说还是红的'],
] as const;

type AttachAt = 'before-record' | 'after-group-reply' | 'after-final-text';
type Trace = string[][];

/** Replay the original order using the repo's native Claude JSONL schema (not a raw ACP capture). */
async function draw({ attachAt, older = false, receipt = true }: { attachAt: AttachAt; older?: boolean; receipt?: boolean }): Promise<Trace> {
  const root = await mkdtemp(join(tmpdir(), 'issue-4960-'));
  try {
    const fixture = (await readFile(join(RECORDS, 'claude-fancy-crowd.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const lines = [0, 1, 10, 11, 12, 15].map((index, n) => ({
      ...fixture[index], timestamp: new Date(zero + [0, 500, 10000, 26100, 26900, 27200][n]!).toISOString(),
    }));
    lines[0].message.content[0].text = opener;
    lines[2].message.content[0].text = finalText;
    lines[3].message.content = lines[3].message.content.slice(0, sends.length);
    const inserts = (lines[3].message.content as { text: string }[]).map((part, index) => {
      const [offset, message] = sends[index]!;
      part.text = part.text.replace(/<!\[CDATA\[[\s\S]*?\]\]>/, `<![CDATA[${message}]]>`);
      return { id: / msg="([^"]+)"/.exec(part.text)![1]!, text: part.text, sentAt: zero + offset, delivery: { state: 'receiving' as const } };
    });
    lines[4].message.content[0].name = 'mcp__gugu__message_send';
    lines[4].message.content[0].input = { text: 'ok' };
    lines[5].message.content[0].text = '已在群里回复。';
    const nativeId = lines[0].uuid as string;
    const previous = older ? [
      { ...lines[0], timestamp: new Date(zero - 10000).toISOString(), uuid: 'older-user' },
      { ...lines[2], timestamp: new Date(zero - 8000).toISOString(), uuid: 'older-answer',
        message: { ...lines[2].message, id: 'msg-older-answer', content: [{ type: 'text', text: oldAnswer }] } },
    ] : [];
    const read = async (count: number) => {
      const rows = [...previous, ...lines.slice(0, count)];
      const path = join(root, 'record.jsonl');
      await writeFile(path, rows.map((row, i) => JSON.stringify({ ...row, parentUuid: rows[i - 1]?.uuid ?? null })).join('\n') + '\n');
      return await decodeRecord('claude', path);
    };
    const opened = attachAt === 'before-record' ? 0 : attachAt === 'after-group-reply' ? 5 : 6;
    const initial = await read(opened);
    const stream = handFedSource(initial.locator, initial.ops);
    const liveId = 'host-turn';
    const referenceId = 'host-reference';
    const timeline = await createSessionTimeline(stream.source, {
      sessionId: 'trial',
      now: () => zero + 49900,
      promptTurns: { byNativeId: id => receipt && id === nativeId ? { turn: liveId, referenceId, opened: true } : undefined, byReceipt: () => [] },
    });
    try {
      const running: TranscriptTurn = {
        id: liveId, referenceId, seq: 1, initiator: 'user', openedAt: zero, startedAt: zero, items: [
          { kind: 'message', id: 'host-question', seq: 1, role: 'user', text: opener, ...(receipt ? { _meta: { guguNativeMessageId: nativeId } } : {}) },
          { kind: 'execute-tool-call', id: 'host-tool', seq: 2, toolCallId: lines[1].message.content[0].id, title: 'Bash', status: 'done' },
          { kind: 'message', id: 'host-answer', seq: 3, role: 'assistant', text: finalText },
        ],
      };
      const paint = async () => {
        const snap = (await timeline.getSnapshot({ limit: 100 }));
        const { settled, active } = splitActiveTurn(snap.turns, snap.runtime?.activeTurnId);
        return [...settled, ...(active ? [active] : [])].flatMap(turn => turn.items.flatMap(item => {
          if (item.kind === 'message') {
            if (item.text === opener) return ['Q'];
            if (item.text === oldAnswer) return ['old answer'];
            return Array.from(item.text.matchAll(/第(?:十七|十八|十九)条 (G[123])/g), match => match[1]!);
          }
          return 'toolCallId' in item && item.toolCallId === groupReplyId ? ['reply'] : [];
        }));
      };
      timeline.syncActiveTurn(running);
      timeline.syncRuntime({ lifecycle: 'working', generating: true, backgroundAgentCount: 0 });
      const trace: Trace = [];
      let before = initial.ops.length;
      if (opened === 0) {
        const beforeBatch = await read(3);
        stream.push(beforeBatch.ops.slice(before));
        before = beforeBatch.ops.length;
      }
      const places = new InsertPlaces();
      inserts.forEach((_, i) => {
        places.hold(inserts.slice(0, i + 1), running);
        timeline.syncInserts(places.list());
      });
      if (opened === 0) {
        trace.push((await paint()));
        const throughBatch = await read(5);
        stream.push(throughBatch.ops.slice(before));
      }
      trace.push((await paint()));
      timeline.syncActiveTurn({ ...running, items: [...running.items, {
        kind: 'execute-tool-call', id: 'group-reply', seq: 4, toolCallId: groupReplyId, title: 'message_send', status: 'done',
      }] });
      return [...trace, (await paint())];
    } finally {
      timeline.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const batch = ['Q', 'G1', 'G2', 'G3'];
const replied = [...batch, 'reply'];

describe('#4960: Claude records group deliveries as a new native turn while its host is still in the first', () => {
  it.each(['after-group-reply', 'after-final-text'] as const)('attaches the host %s without moving replies above its opener', async attachAt => {
    expect(await draw({ attachAt })).toEqual([batch, replied]);
  });

  it('does not erase an earlier question with identical text but a different native ID', async () => {
    expect(await draw({ attachAt: 'after-group-reply', older: true })).toEqual([
      ['Q', 'old answer', ...batch], ['Q', 'old answer', ...replied],
    ]);
  });

  it('keeps the already open conversation in order before and after the native batch is written', async () => {
    expect(await draw({ attachAt: 'before-record' })).toEqual([batch, batch, replied]);
  });

  it('preserves data rather than deleting a closed opener without a receipt', async () => {
    expect(await draw({ attachAt: 'after-group-reply', receipt: false })).toEqual([['Q', ...batch], ['Q', ...replied]]);
  });
});
