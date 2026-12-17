/** @jsxImportSource solid-js */
// Desktop run log, design B: progress 15/23, its tally 13/20 four px under it, 17 px between steps, code without backticks.
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '../chat-context';
import { createChatState } from '../state/chat-state';
import { createChatView } from '../chat-view';
import type { TranscriptTurn } from '../model';
import { defaultChatTranslator } from '../localization';
import { zhCNMessages } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });
let seq = 0;
const cmd = (id: string) => ({ kind: 'execute-tool-call', id, seq: ++seq, toolCallId: id, title: 'pnpm lint', status: 'done', command: 'pnpm lint', outputText: 'ok' }) as const;
const mcp = (id: string) => ({ kind: 'mcp-tool-call', id, seq: ++seq, toolCallId: id, server: 'github', tool: 'get_run', title: 'get_run', status: 'done', rawInput: '{}', rawOutput: 'ok' }) as const;
const group = (id: string, text: string, cmds: number, mcps: number) => [
  { kind: 'message', id, seq: ++seq, role: 'assistant', text },
  { kind: 'thinking', id: `${id}-think`, seq: ++seq, text: 'hmm' },
  ...Array.from({ length: cmds }, (_, i) => cmd(`${id}-c${i}`)),
  ...Array.from({ length: mcps }, (_, i) => mcp(`${id}-m${i}`)),
];
const turn = (): TranscriptTurn => ({ id: 't', seq: 1, initiator: 'user', outcome: { kind: 'done' }, startedAt: 0, endedAt: 1327000, items: [
  { kind: 'message', id: 'input', seq: ++seq, role: 'user', text: 'CI 构建失败了，有一个失败。等 CI 全部通过之后，你把这个 PR 告诉杨的 Agent，让他合 PR。' },
  ...group('n1', '我会先查 #5788 的失败日志，修复后跟到所有 CI 通过，再核实杨的 Agent 身份并请他合并。', 7, 4),
  ...group('n2', '失败项是 `Source checks`。三个函数超出了仓库的复杂度限制。', 15, 9),
  ...group('n3', '修复已推到 `6953e8d8c0`，本地仓库级 ESLint 和类型检查已通过。', 20, 10),
  { kind: 'message', id: 'final', seq: ++seq, role: 'assistant', text: '原先失败的 `Source checks` 已通过。目前 12 项通过、4 项按规则跳过，只剩 Android 构建还在跑。' },
] } as TranscriptTurn);

it('lays out the desktop run log as design B', async () => {
  await page.viewport(760, 900);
  const context = createChatContext({ locale: () => 'zh-CN',
    translator: (key, values) => {
      const text = zhCNMessages[key as keyof typeof zhCNMessages];
      return text ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`)) : defaultChatTranslator(key, values);
    }, layout: { preset: 'double', agentConversation: true, userGutter: 0 } });
  const state = createChatState(context);
  state.transcript.history.seed([turn()]);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;left:0;top:0;width:760px;height:900px';
  const view = createChatView({ context, state, parent: host, commands: { conversationAgentName: () => 'agent' } });
  cleanup.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  await until('final', () => !!host.querySelector('[data-user-card="final"]'));
  host.querySelector<HTMLButtonElement>('[data-conversation-process]')!.click();
  await until('steps', () => !!host.querySelector('[data-conversation-narration="n3"]'));
  await untilStable('settle', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height);
  const box = (el: Element) => el.getBoundingClientRect();
  const narrations = [...host.querySelectorAll<HTMLElement>('[data-conversation-narration]')];
  const tallies = [...host.querySelectorAll<HTMLElement>('[data-slot="tool-run"]')];
  // The first progress line does not fit one line at this width: it folds onto a second line instead of losing words.
  expect(narrations.map(el => [el.offsetHeight, getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight]))
    .toEqual([[46, '15px', '23px'], [23, '15px', '23px'], [23, '15px', '23px']]);
  expect(narrations[0].textContent).toBe('我会先查 #5788 的失败日志，修复后跟到所有 CI 通过，再核实杨的 Agent 身份并请他合并。');
  expect(narrations[0].querySelector('[aria-expanded]')).toBeNull();
  const labels = tallies.map(el => el.querySelector<HTMLElement>('[data-collapse-id] span[style]')!);
  expect(labels.map(el => [el.textContent, getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight])).toEqual([
    ['思考 1 次 · 命令 7 条 · MCP 工具 4 个', '13px', '20px'],
    ['思考 1 次 · 命令 15 条 · MCP 工具 9 个', '13px', '20px'],
    ['思考 1 次 · 命令 20 条 · MCP 工具 10 个', '13px', '20px'],
  ]);
  // The tally's text line starts 4 px under its progress line; the next progress line starts 17 px under the tally's text.
  expect(tallies.map((el, i) => Math.round(box(labels[i]).top - box(narrations[i]).bottom))).toEqual([4, 4, 4]);
  expect([0, 1].map(i => Math.round(box(narrations[i + 1]).top - box(labels[i]).bottom))).toEqual([17, 17]);
  expect(narrations.map(el => el.textContent!.includes('`'))).toEqual([false, false, false]);
  expect([...narrations[2].querySelectorAll('code')].map(el => [el.textContent, getComputedStyle(el).fontFamily.includes('Mono') || getComputedStyle(el).fontFamily.includes('Menlo')]))
    .toEqual([['6953e8d8c0', true]]);
});
