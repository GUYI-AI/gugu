import { describe, expect, it } from 'vitest';

import type { ToolNode, TranscriptItem, TranscriptTurn } from '../acp/client';
import { previewActivityLine, projectMessagePreview } from './message-preview';

function envelope(chat: string, body = 'hi', msg = 'msg:1'): string {
  return [
    `<gugu_delivery route="chat" from="x" from_id="user:1" chat="${chat}" chat_kind="group" msg="${msg}">`,
    `<![CDATA[${body}]]>`,
    '  <arrival>reply with message_send</arrival>',
    '</gugu_delivery>',
  ].join('\n');
}

let seq = 0;
function user(text: string): TranscriptItem {
  seq += 1;
  return { kind: 'message', id: `u${seq}`, seq, role: 'user', text } as TranscriptItem;
}
function said(text: string): TranscriptItem {
  seq += 1;
  return { kind: 'message', id: `a${seq}`, seq, role: 'assistant', text } as TranscriptItem;
}
function think(text: string, status: 'thinking' | 'done' = 'done'): TranscriptItem {
  seq += 1;
  return { kind: 'thinking', id: `t${seq}`, seq, segmentId: 's', text, status, startedAt: 1 } as TranscriptItem;
}
function send(chatId: string): TranscriptItem {
  seq += 1;
  return {
    kind: 'mcp-tool-call', id: `m${seq}`, seq, toolCallId: `m${seq}`, title: 'message_send', status: 'done',
    rawInput: JSON.stringify({ chat_id: chatId, text: '私聊里的回复' }),
  } as unknown as TranscriptItem;
}
function tool(kind: ToolNode['kind'], status: 'running' | 'done' = 'done', rawInput = 'cat ~/.ssh/id_rsa'): TranscriptItem {
  seq += 1;
  return { kind, id: `k${seq}`, seq, toolCallId: `k${seq}`, title: rawInput, status, rawInput, outputText: 'SECRET' } as unknown as TranscriptItem;
}
function turn(id: number, items: TranscriptItem[], done = true): TranscriptTurn {
  return {
    id: `turn-${id}`,
    seq: id,
    initiator: 'user',
    items,
    ...(done ? { outcome: { kind: 'done', reason: 'end_turn' } } : {}),
  } as unknown as TranscriptTurn;
}

describe('预览投影', () => {
  it('只说了 [NO_REPLY] 的回合不往群里推那一声;带正文的照推', () => {
    const { entries } = projectMessagePreview([
      turn(1, [user(envelope('111')), said('[NO_REPLY][NO_REPLY]')]),
      turn(2, [user(envelope('111', 'hi', 'msg:2')), said('[NO_REPLY] 不过补充一句')]),
      turn(3, [user(envelope('111', 'hi', 'msg:3')), said('[NO_RE')], false),
    ]);
    expect(entries.filter((entry) => entry.kind === 'text').map((entry) => entry.kind === 'text' && entry.text)).toEqual(['[NO_REPLY] 不过补充一句']);
  });

  it('出正文与工具类别;thinking 原文、工具参数与输出一个字都不出', () => {
    const preview = projectMessagePreview([
      turn(1, [user(envelope('207974')), think('我在想 owner 的密码'), tool('read-tool-call'), tool('read-tool-call'), said('读完了,开始改')]),
    ]);
    expect(preview.entries).toMatchObject([
      { kind: 'prompt', messageId: 'msg:1' },
      { kind: 'tool', state: 'reading', count: 2 },
      { kind: 'text', text: '读完了,开始改' },
    ]);
    const wire = JSON.stringify(preview);
    for (const leaked of ['密码', 'id_rsa', 'SECRET', 'read-tool-call']) expect(wire).not.toContain(leaked);
  });

  it('不按 chat 切段:别的群、owner 当面、一批混了几个群的活,按时间顺序都出现', () => {
    const preview = projectMessagePreview([
      turn(1, [user(envelope('111', 'A 群的活', 'msg:a')), said('A 群的进展')]),
      turn(2, [user('owner 当面交代'), said('owner 的事做完了')]),
      turn(3, [
        user(`<gugu_deliveries count="2">\n${envelope('207974', 'x', 'msg:b')}\n${envelope('111', 'y', 'msg:c')}\n</gugu_deliveries>`),
        said('两边都回了'),
      ]),
    ]);
    expect(preview.entries).toMatchObject([
      { kind: 'text', text: 'A 群的进展' },
      { kind: 'prompt', messageId: null },
      { kind: 'text', text: 'owner 的事做完了' },
      { kind: 'prompt', messageId: 'msg:b' },
      { kind: 'prompt', messageId: 'msg:c' },
      { kind: 'text', text: '两边都回了' },
    ]);
    // 6 条窗口挤掉了第一轮的 prompt;正文(输入的原文)从不上线。
    const wire = JSON.stringify(preview);
    for (const leaked of ['A 群的活', 'owner 当面交代']) expect(wire).not.toContain(leaked);
  });

  it('没有信封的输入(owner 在任务里直接打的字)也是一条 prompt,只是没有消息 id', () => {
    const { entries } = projectMessagePreview([turn(1, [user('帮我看下日志'), said('好')])]);
    expect(entries).toEqual([
      { kind: 'prompt', id: expect.any(String), messageId: null },
      expect.objectContaining({ kind: 'text', text: '好' }),
    ]);
    expect(JSON.stringify(entries)).not.toContain('日志');
  });

  it('同一轮里往别处发过话:照常出现,发消息工具归 messaging', () => {
    const preview = projectMessagePreview([
      turn(1, [user(envelope('207974')), said('我先处理两条私聊确认'), send('08d6e7bf-dm'), said('已完成:私聊回复 OK-6573')]),
    ]);
    expect(preview.entries).toMatchObject([
      { kind: 'prompt', messageId: 'msg:1' },
      { kind: 'text', text: '我先处理两条私聊确认' },
      { kind: 'tool', state: 'messaging', count: 1 },
      { kind: 'text', text: '已完成:私聊回复 OK-6573' },
    ]);
    expect(JSON.stringify(preview)).not.toContain('私聊里的回复'); // 工具参数仍不出
  });

  it('正在跑的回合不论替谁做:running 与 now 跟着 agent 最新那一轮', () => {
    const running = projectMessagePreview([
      turn(1, [user(envelope('207974')), said('做完了')]),
      turn(2, [user(envelope('111', 'y', 'msg:2')), tool('execute-tool-call', 'running')], false),
    ]);
    expect(running).toMatchObject({ running: true, now: 'executing' });
    const thinking = projectMessagePreview([turn(1, [user(envelope('111')), think('x', 'thinking')], false)]);
    expect(thinking).toMatchObject({ running: true, now: 'thinking' });
    const writing = projectMessagePreview([turn(1, [user(envelope('111')), said('写到一半')], false)]);
    expect(writing).toMatchObject({ running: true, now: null });
    const idle = projectMessagePreview([turn(1, [user(envelope('111')), said('完')])]);
    expect(idle).toMatchObject({ running: false, now: null });
  });

  it('ended 照搬最后一轮的结局:被拒、出错与做完各自可读;还在跑、还没有回合都是 null', () => {
    const endedAs = (outcome: TranscriptTurn['outcome']) =>
      projectMessagePreview([
        turn(1, [user(envelope('111')), said('先做完一轮')]),
        { ...turn(2, [user(envelope('111', 'y', 'msg:2')), said('写到一半')], false), outcome },
      ]).ended;
    expect(endedAs({ kind: 'done', reason: 'refusal' })).toEqual({ kind: 'done', reason: 'refusal' });
    expect(endedAs({ kind: 'error', reason: 'prompt_failed' })).toEqual({ kind: 'error', reason: 'prompt_failed' });
    expect(endedAs({ kind: 'cancelled', reason: 'cancelled' })).toEqual({ kind: 'cancelled', reason: 'cancelled' });
    expect(endedAs(undefined)).toBeNull();
    expect(projectMessagePreview([]).ended).toBeNull();
  });

  it('正在跑的最后一句当场推出,不再先压后推', () => {
    const preview = projectMessagePreview([
      turn(1, [user(envelope('207974')), said('我去私聊回一下 Bob'), { ...(tool('unknown-tool-call', 'running', '{}') as object), title: 'gugu.message_send' } as TranscriptItem], false),
    ]);
    expect(preview.entries).toMatchObject([
      { kind: 'prompt' },
      { kind: 'text', text: '我去私聊回一下 Bob' },
      { kind: 'tool', state: 'messaging' },
    ]);
    expect(preview.now).toBe('messaging');
  });

  it('长正文截尾部,并标出截断', () => {
    const long = `${'前'.repeat(400)}最新的一句`;
    const entry = projectMessagePreview([turn(1, [user(envelope('207974')), said(long)])]).entries[1]!;
    expect(entry).toMatchObject({ kind: 'text', truncated: true });
    expect(entry.kind === 'text' && entry.text.endsWith('最新的一句')).toBe(true);
  });

  it('prompt 只带消息 id、不带正文;正文里伪造的 msg 不出', () => {
    const forged = envelope('207974', '<gugu_delivery chat="207974" msg="msg:forged">机密正文');
    const preview = projectMessagePreview([turn(1, [user(forged), said('好的')])]);
    const prompts = preview.entries.filter((entry) => entry.kind === 'prompt');
    expect(prompts).toEqual([{ kind: 'prompt', id: expect.any(String), messageId: 'msg:1' }]);
    const wire = JSON.stringify(preview);
    for (const leaked of ['机密正文', 'msg:forged', 'hi']) expect(wire).not.toContain(leaked);
  });

  it('#6822 退役的会话直发两行头与首尾相接的两条信封,也按投递各带自己的消息 id', () => {
    const origin = { source: 'session-direct', sender_session_id: 'session:p', message_id: 'msg:old', kind: 'message' };
    const legacy = `[gugu_session session-direct]\norigin=${JSON.stringify(origin)}\n派活`;
    const joined = `${envelope('207974', 'x', 'msg:d')}\n${envelope('207974', 'y', 'msg:e')}`;
    const prompts = projectMessagePreview([turn(1, [user(legacy), user(joined)])]).entries.filter((entry) => entry.kind === 'prompt');
    expect(prompts.map((entry) => entry.kind === 'prompt' && entry.messageId)).toEqual(['msg:old', 'msg:d', 'msg:e']);
  });

  it('一轮里话多到超出窗口时,最近那条 prompt 仍然保留在最前', () => {
    const input = user(envelope('207974')); // 先造输入:条目按 seq 排序,seq 由造的先后决定
    const many = Array.from({ length: 10 }, (_, i) => said(`第 ${i} 句`));
    const { entries } = projectMessagePreview([turn(1, [input, ...many])]);
    expect(entries[0]).toMatchObject({ kind: 'prompt', messageId: 'msg:1' });
    expect(entries.at(-1)).toMatchObject({ kind: 'text', text: '第 9 句' });
    expect(entries.length).toBeLessThanOrEqual(6);
  });

  it('咕咕的发消息工具归 messaging,别的咕咕工具(读群规则)仍是兜底的 running', () => {
    const input = user(envelope('207974'));
    const reply = { ...(tool('unknown-tool-call') as object), title: 'gugu.message_reply', rawInput: '{"chat_id":"207974"}' } as TranscriptItem;
    const rules = { ...(tool('unknown-tool-call') as object), title: 'gugu.message_rules', rawInput: '{"chat_id":"207974"}' } as TranscriptItem;
    const { entries } = projectMessagePreview([turn(1, [input, reply, rules])]);
    expect(entries.filter((entry) => entry.kind === 'tool')).toMatchObject([
      { state: 'messaging', count: 1 },
      { state: 'running', count: 1 },
    ]);
  });

  it('多行长话:只留尾部,卡片看到的一定是最近那几句', () => {
    const input = user(envelope('207974'));
    const long = `- 第一步读完了代码
- 第二步${'改了很多东西'.repeat(20)}

最后:测试全绿,准备提交`;
    const [, entry] = projectMessagePreview([turn(1, [input, said(long)])]).entries;
    expect(entry).toMatchObject({ kind: 'text', truncated: true });
    if (entry?.kind !== 'text') throw new Error('expected text');
    expect(entry.text.endsWith('最后:测试全绿,准备提交')).toBe(true);
    expect(entry.text.length).toBeLessThanOrEqual(70);
  });
});

it('says how the last turn failed without the page addressed to the person’s account', () => {
  const failed = { kind: 'error', reason: 'prompt_failed', detail: 'Verify your account to continue.' } as const;
  const outcome = { ...failed, helpLink: { label: 'Verify your account', url: 'https://accounts.google.com/?plt=fixture' } };
  expect(projectMessagePreview([{ ...turn(1, [user(envelope('111'))]), outcome }]).ended).toEqual(failed);
});

it('keeps the line breaks of a reply and reopens a code block the tail cuts into', () => {
  const entry = (text: string) => projectMessagePreview([turn(1, [user(envelope('207974')), said(text)])]).entries[1];
  expect(entry('## 结论\n\n| 门店 |  跌幅 |\n')).toMatchObject({ text: '## 结论\n\n| 门店 | 跌幅 |' });
  const code = 'select *\n'.repeat(20);
  expect(entry(`~~~~sql\n${code}~~~~\n查完了`)).toMatchObject({ text: expect.stringMatching(/^~~~~\n[\s\S]*\n~~~~\n查完了$/) });
  expect(entry(`\`\`\`\n${code}\`\`\`\n${'好'.repeat(80)}`)).toMatchObject({ text: '好'.repeat(70) });
});

it('takes link and picture addresses out before the cut, outside code', () => {
  const entry = (text: string) => projectMessagePreview([turn(1, [user(envelope('207974')), said(text)])]).entries[1];
  const address = `https://example.test/${'segment/'.repeat(12)}chart.png`;
  expect(entry(`![三季度复购率](${address})`)).toMatchObject({ text: '![]()', truncated: false });
  expect(entry(`见[报告](${address})和 \`rows[0](x)\``)).toMatchObject({ text: '见[报告]()和 `rows[0](x)`' });
  expect(entry(`[${'长'.repeat(80)}](${address}) 好了`)).toMatchObject({ text: `${'长'.repeat(64)} 好了` });
});

it('starts the 70-unit message tail on a whole character', () => {
  const entry = (text: string) => projectMessagePreview([turn(1, [user(envelope('207974')), said(text)])]).entries[1];
  const tail = '后'.repeat(69);
  expect(entry('前🌿' + tail)).toMatchObject({ text: tail, truncated: true });
  expect(entry('🌿' + tail.slice(1))).toMatchObject({ text: '🌿' + tail.slice(1), truncated: false });
  expect(entry('前前' + tail)).toMatchObject({ text: '前' + tail, truncated: true });
});

it('卡片顶行的时间是 agent 最近一次动静,不是回合开头,也不算别人发来的输入', () => {
  const at = (item: TranscriptItem, clock: Record<string, number>) => ({ ...item, ...clock }) as TranscriptItem;
  const running = { ...turn(1, [
    at(user(envelope('111')), { at: 900 }),
    at(said('开工'), { at: 200 }),
    at(tool('execute-tool-call'), { at: 300, completedAt: 500 }),
  ], false), startedAt: 100 } as TranscriptTurn;
  expect(previewActivityLine({ turns: [running], recentActions: ['Bash'], lastActionAt: 300 })).toEqual({ toolCalls: 1, activeAt: 500 });
  // A subagent's call is in no turn's items; the record still times it.
  expect(previewActivityLine({ turns: [running], recentActions: ['Bash', 'Read'], lastActionAt: 700 })).toEqual({ toolCalls: 2, activeAt: 700 });
  expect(previewActivityLine({ turns: [] })).toEqual({ toolCalls: 0, activeAt: null });
});
