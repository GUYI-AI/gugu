/** @jsxImportSource solid-js */
// GUYI-AI/gugu-dev#1992 The group-rules notice reaches a session as a delivery whose body is empty and whose words are
// its <group_rules>. It reads as one muted line naming the group, collapsed, opening to the rules — never a bare sender.
import { afterEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import '../../../../apps/desktop/src/session/renderer/index.css';
import '../../../../packages/session-ui/src/styles/tokens.css';
import { nativeChatAppearance } from '../../../../apps/desktop/src/session/renderer/lib/chat/native-chat-appearance.css';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptTurn } from '@session-chat/model';
import { zhCNMessages, type SessionMessageKey } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const dispose: Array<() => void> = [];
afterEach(() => { dispose.splice(0).forEach(fn => fn()); delete document.documentElement.dataset.theme; });
const capturePhase = import.meta.env.VITE_GROUP_RULES_CAPTURE_PHASE;

// The envelope as the inbox reader writes it for a group-rules notice: empty body, the rules in <group_rules>.
const rules = '本群的测试机（mac1）并行规则：同一时间只跑一套全量闸；起实例前先领槽，用完立刻归还。';
const envelope = (rulesElement: string) => `<gugu_delivery route="chat" from="Gugu" from_id="system:gugu" chat="216009" chat_kind="group" msg="msg:5a1c0e0e-0000-4000-8000-000000000001" seq="42" at="2026-12-05 02:40 UTC+8">
  ${rulesElement}
<![CDATA[]]></gugu_delivery>`;
const setNotice = envelope(`<group_rules><![CDATA[${rules}]]></group_rules>`);
const clearedNotice = envelope('<group_rules removed="true"/>');

function mount(mode: 'light' | 'dark', notice = setNotice) {
  const host = document.createElement('div');
  host.className = `${mode === 'dark' ? 'emdark' : 'emlight'} ${nativeChatAppearance}`;
  document.documentElement.dataset.theme = mode;
  host.style.cssText = 'position:fixed;inset:0;width:720px;height:640px;background:var(--chat-bg);color:var(--chat-fg)';
  document.body.append(host);
  const context = createChatContext({ locale: () => 'zh-CN', chatName: (chat) => chat === '216009' ? '研发' : null, translator: (key, values) => {
    let value = zhCNMessages[key as SessionMessageKey];
    if (value === undefined) throw new Error(`Missing real translation: ${key}`);
    for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement));
    return value;
  } });
  context.setLayout({ preset: 'double', userGutter: 0, agentConversation: true });
  const state = createChatState(context);
  const transcript = document.createElement('div');
  transcript.style.cssText = 'width:100%;height:640px';
  host.append(transcript);
  const view = createChatView({ context, state, parent: transcript, padTop: 32, padBottom: 0, commands: { conversationAgentName: () => 'hi 2' } });
  state.transcript.history.seed([
    { id: 't1', seq: 1, initiator: 'user', startedAt: 1796410800000, endedAt: 1796410806000, outcome: { kind: 'done', reason: 'end_turn' },
      items: [
        { kind: 'message', id: 'hi', seq: 1, role: 'user', at: 1796410800000, text: 'hi' },
        { kind: 'message', id: 'r1', seq: 2, role: 'assistant', at: 1796410805000, text: '你好，有什么可以帮你？' },
      ] },
    { id: 't2', seq: 2, initiator: 'user', startedAt: 1796410900000, endedAt: 1796410906000, outcome: { kind: 'done', reason: 'end_turn' },
      items: [
        { kind: 'message', id: 'rules-notice', seq: 3, role: 'user', at: 1796410900000, text: notice },
        { kind: 'message', id: 'r2', seq: 4, role: 'assistant', at: 1796410905000, text: '已看到本群的测试机（mac1）并行规则，之后照做。' },
      ] },
  ] as TranscriptTurn[]);
  dispose.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  return host;
}

async function settle(host: HTMLElement) {
  await untilStable('transcript geometry settles', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height);
  await document.fonts.ready;
}

it.each(['light', 'dark'] as const)('reads the notice as one folded line naming its group in %s', async (mode) => {
  await page.viewport(720, 640);
  const host = mount(mode);
  await until('the reply after the notice mounts', () => host.textContent?.includes('已看到本群') ?? false);
  await settle(host);
  if (capturePhase) await page.screenshot({ element: host, path: `__screenshots__/group-rules-${capturePhase}-${mode}-collapsed.png` });
  const line = () => host.querySelector<HTMLElement>('[data-scheduled-prompt] [data-slot="semantic-disclosure"]');
  expect(line()?.textContent).toBe('收到「研发」的群规则');
  expect(host.textContent).not.toContain(rules);
  expect(host.textContent).not.toContain('Gugu');
  await userEvent.click(line()!.querySelector('[data-slot="collapse-header"]')!);
  await until('the rules open under the line', () => host.textContent?.includes(rules) ?? false);
  await settle(host);
  if (capturePhase) await page.screenshot({ element: host, path: `__screenshots__/group-rules-${capturePhase}-${mode}-expanded.png` });
});

it.each(['light', 'dark'] as const)('names the group when its rules were removed in %s', async (mode) => {
  await page.viewport(720, 640);
  const host = mount(mode, clearedNotice);
  await until('the reply after the notice mounts', () => host.textContent?.includes('已看到本群') ?? false);
  await settle(host);
  if (capturePhase) await page.screenshot({ element: host, path: `__screenshots__/group-rules-${capturePhase}-${mode}-cleared.png` });
  expect(host.querySelector('[data-scheduled-prompt] [data-slot="semantic-disclosure"]')?.textContent).toBe('「研发」的群规则已撤销');
  expect(host.textContent).not.toContain('Gugu');
});
