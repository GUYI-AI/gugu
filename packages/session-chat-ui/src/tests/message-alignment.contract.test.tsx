/** @jsxImportSource solid-js */
import { textFilePatch } from '@gugu/session-core/lib';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import '../../../../apps/desktop/src/session/renderer/index.css';
import '../../../../packages/session-ui/src/styles/tokens.css';
import { nativeChatAppearance } from '../../../../apps/desktop/src/session/renderer/lib/chat/native-chat-appearance.css';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { ChatCommands } from '@session-chat/commands';
import type { ChatLayout } from '@session-chat/core/layout/preset';
import type { TranscriptTurn } from '@session-chat/model';
import { zhCNMessages, type SessionMessageKey } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const dispose: Array<() => void> = [];
afterEach(() => { dispose.splice(0).forEach(fn => fn()); delete document.documentElement.dataset.theme; });
const capturePhase = import.meta.env.VITE_ALIGNMENT_CAPTURE_PHASE;
const scheduled = `<gugu_delivery route="scheduled" from="Gugu" from_id="system:gugu" schedule="三图 + 合并账 每小时整点更新 + 任务对账" msg="msg:scheduled"><![CDATA[整点更新看板、对任务账（总主管的职责）。每小时出一次，别漏任务。

1. 先对账：把这一小时里收到的每条主管回报逐条对应到现有任务。
2. 更新看板：核对负责人、进度、下一步和截止时间。]]></gugu_delivery>`;
const incoming = `<gugu_delivery route="chat" from="云端与后端主管（Claude）" from_id="user:cloud-lead" chat="test" chat_kind="group" msg="msg:incoming"><![CDATA[预发云电脑控制器已恢复，三个服务均正常。窗口里的验证按约进行；完成后先清理专用测试宿主和会话，再交验收原件。]]></gugu_delivery>`;

function mount(width: number, mode: string, layout: ChatLayout = { preset: 'double', userGutter: 0, agentConversation: true }, finalText = '', commands: ChatCommands = {}) {
  const host = document.createElement('div');
  host.className = `${mode === 'dark' ? 'emdark' : 'emlight'} ${nativeChatAppearance}`;
  document.documentElement.dataset.theme = mode;
  host.style.cssText = `position:fixed;inset:0;width:${width}px;height:1000px;background:var(--chat-bg);color:var(--chat-fg)`;
  document.body.append(host);
  const context = createChatContext({ locale: () => 'zh-CN', translator: (key, values) => {
    let value = zhCNMessages[key as SessionMessageKey];
    if (value === undefined) throw new Error(`Missing real translation: ${key}`);
    for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement));
    return value;
  } });
  context.setLayout(layout);
  const state = createChatState(context);
  const transcript = document.createElement('div');
  transcript.style.cssText = 'width:100%;height:1000px';
  host.append(transcript);
  const view = createChatView({ context, state, parent: transcript, padTop: 32, padBottom: 0, commands: { conversationAgentName: () => '咕咕总主管（Claude）', ...commands } });
  // Shape from the owner's target turn: one user-initiated turn receives a
  // scheduled delivery, completes a tool, then receives a chat delivery and
  // ends without a closing reply. All content/identifiers below are test data.
  state.transcript.history.seed([{
    id: 'owner-shape', seq: 579, initiator: 'user',
    startedAt: 1793811601067, endedAt: 1793811624216,
    outcome: { kind: 'done', reason: 'end_turn' },
    items: [
      { kind: 'message', id: 'scheduled-input', seq: 1, role: 'user', at: 1793811602424, text: scheduled },
      { kind: 'unknown-tool-call', id: 'tool', toolCallId: 'tool', seq: 2, at: 1793811609816,
        completedAt: 1793811622250, status: 'done', name: 'read-only probe', title: '结构复现', toolName: 'read-only probe', outputText: '测试工具结果' },
      { kind: 'message', id: 'incoming-input', seq: 3, role: 'user', at: 1793811616516, text: incoming },
      { kind: 'message', id: 'final', seq: 4, role: 'assistant', at: 1793811624086, text: finalText },
    ],
  } as TranscriptTurn]);
  const backgroundState = state;
  state.session.setBackgroundTasks({ commands: [], subagents: [{ id: 'child', launchToolCallId: 'child-call', name: '核对验收原件', completedSteps: 0, calls: [], elapsedMs: 0, startedAt: 1793811601067, canCancel: true }] });
  dispose.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  return { host, transcript, context, state, backgroundState };
}

it.each([{ width: 1440, mode: 'light' }, { width: 1440, mode: 'dark' }, { width: 480, mode: 'light' }, { width: 480, mode: 'dark' }])('centers the delivery metadata at $width in $mode', async ({ width, mode }) => {
  await page.viewport(width, 1000);
  const { host } = mount(width, mode);
  const header = () => host.querySelector<HTMLElement>('[data-scheduled-prompt] [data-slot="semantic-disclosure"]');
  await until('real scheduled header mounts', () => !!header());
  await untilStable('real transcript geometry settles', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height);
  await document.fonts.ready;
  const scheduledCard = header()!.closest('[data-scheduled-prompt]')!;
  const source = header()!.lastElementChild!;
  const lastFact = source.lastElementChild!;
  const reading = {
    phase: capturePhase ?? 'test', width, mode,
    headerRight: lastFact.getBoundingClientRect().right,
    headerContainerRight: header()!.getBoundingClientRect().right,
    summaryCenter: (source.getBoundingClientRect().left + source.getBoundingClientRect().right) / 2,
    rowCenter: (header()!.getBoundingClientRect().left + header()!.getBoundingClientRect().right) / 2,
    headerJustify: getComputedStyle(source).justifyContent,
  };
  if (capturePhase) {
    console.log(`ALIGNMENT_READING ${JSON.stringify(reading)}`);
    await page.screenshot({ element: host, path: `__screenshots__/alignment-${capturePhase}-${mode}-${width}.png` });
  }
  expect(scheduledCard.querySelector('[data-user-card]')).toBeNull();
  expect(scheduledCard.textContent).toBe('定时任务：三图 + 合并账 每小时整点更新 + 任务对账');
  expect(Math.abs(reading.summaryCenter - reading.rowCenter)).toBeLessThanOrEqual(1);
});

it('keeps the scheduled prompt expandable after alignment', async () => {
  await page.viewport(480, 1000);
  const { host } = mount(480, 'light');
  const card = () => host.querySelector<HTMLElement>('[data-scheduled-prompt]');
  await until('scheduled source mounts', () => !!card());
  card()!.querySelector<HTMLButtonElement>('button[data-collapse-id]')!.click();
  await until('scheduled original prompt opens', () => card()!.textContent!.includes('1. 先对账'));
  card()!.querySelector<HTMLButtonElement>('button[data-collapse-id]')!.click();
  await until('scheduled original prompt closes', () => !card()!.textContent!.includes('1. 先对账'));
});

it('folds only the scheduled part of a mixed delivery batch', async () => {
  const { host, state } = mount(390, 'light');
  state.transcript.history.seed([{ id: 'mixed', seq: 1, initiator: 'user', trigger: { kind: 'owner' },
    outcome: { kind: 'done' }, items: [{ kind: 'message', id: 'mixed-input', seq: 0, role: 'user',
      text: `${scheduled}\n${incoming}`, _meta: { guguOrigin: 'communication' } }] }]);
  await until('mixed scheduled disclosure mounts', () => !!host.querySelector('[data-scheduled-prompt]'));
  const card = () => host.querySelector<HTMLElement>('[data-scheduled-prompt]')!;
  expect(card().textContent).toBe('定时任务：三图 + 合并账 每小时整点更新 + 任务对账');
  expect(host.textContent).toContain('预发云电脑控制器已恢复');
  expect(host.textContent).not.toContain('1. 先对账');
  card().querySelector<HTMLButtonElement>('[data-collapse-id]')!.click();
  await until('one mixed prompt expands', () => card().textContent!.includes('1. 先对账'));
  expect(card().textContent).not.toContain('预发云电脑控制器已恢复');
});

it('uses a generic schedule label when authentic older metadata has no title', async () => {
  const { host, state } = mount(390, 'dark');
  state.transcript.history.seed([{ id: 'old-schedule', seq: 1, initiator: 'user', outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'old-input', seq: 0, role: 'user', text: scheduled.replace(/ schedule="[^"]*"/, '') }] }]);
  await until('untitled scheduled disclosure mounts', () => !!host.querySelector('[data-scheduled-prompt]'));
  expect(host.querySelector('[data-scheduled-prompt]')!.textContent).toBe('定时任务');
});

it.each([{ width: 1440, mode: 'light' }, { width: 1440, mode: 'dark' }, { width: 480, mode: 'light' }, { width: 480, mode: 'dark' }])('keeps single full-width source metadata at its original edge at $width in $mode', async ({ width, mode }) => {
  await page.viewport(width, 1000);
  const { host } = mount(width, mode, { preset: 'single', userGutter: 0 });
  const card = () => host.querySelector<HTMLElement>('[data-delivery-route="scheduled"]');
  await until('single full-width delivery mounts', () => !!card()?.querySelector('[data-slot="delivery-avatar"]'));
  const source = card()!.querySelector<HTMLElement>('[data-slot="delivery-header"]')!;
  const avatar = source.querySelector<HTMLElement>('[data-slot="delivery-avatar"]')!;
  const bubble = card()!.querySelector<HTMLElement>('[data-user-card]')!;
  await untilStable('single source position settles', () => avatar.getBoundingClientRect().left);
  const reading = {
    phase: capturePhase ?? 'test', width, mode, layout: 'single',
    avatarLeft: avatar.getBoundingClientRect().left,
    senderLeft: source.querySelector('[data-slot="delivery-sender"]')!.getBoundingClientRect().left,
    routeLeft: source.querySelector('[data-slot="delivery-route"]')!.getBoundingClientRect().left,
    sourceRight: source.firstElementChild!.lastElementChild!.getBoundingClientRect().right,
    headerLeft: source.getBoundingClientRect().left,
    bubbleLeft: bubble.getBoundingClientRect().left,
    bubbleRight: bubble.getBoundingClientRect().right,
  };
  if (capturePhase) {
    console.log(`SINGLE_ALIGNMENT_READING ${JSON.stringify(reading)}`);
    await page.screenshot({ element: host, path: `__screenshots__/alignment-${capturePhase}-single-${mode}-${width}.png` });
  }
  expect(bubble.getBoundingClientRect().width).toBeGreaterThan(100);
  expect(Math.abs(reading.avatarLeft - reading.headerLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(reading.avatarLeft - reading.bubbleLeft)).toBeLessThanOrEqual(1);
});

it('retains the traditional transcript inset and attached process controls', async () => {
  await page.viewport(1440, 1000);
  const { host, transcript, state, context } = mount(1440, 'light', { preset: 'double', userGutter: 0, agentConversation: true }, '任务已完成，核对记录保留。');
  state.session.setBackgroundTasks({ commands: [{ id: 'command', launchToolCallId: 'launch', taskId: 'task', name: 'pnpm test' }], subagents: [] });
  await until('background remains attached to the conversation process', () => !!transcript.querySelector('[data-slot="background-tasks-pill"]'));
  expect(transcript.querySelector('[data-slot="background-tasks"]')).toBeNull();
  context.setLayout({ preset: 'single', userGutter: 0 });
  await until('traditional standalone row restores the tool inset', () => host.querySelector<HTMLElement>('[data-slot="background-tasks"]')?.closest<HTMLElement>('[data-row-kind]')?.dataset.rowInset === '16');
});


it.each([{ width: 1440, mode: 'light' }, { width: 1440, mode: 'dark' }, { width: 480, mode: 'light' }, { width: 480, mode: 'dark' }])('preserves a normal reply footer in the same root at $width in $mode', async ({ width, mode }) => {
  await page.viewport(width, 1000);
  const { host } = mount(width, mode, { preset: 'double', userGutter: 0, agentConversation: true }, '任务已完成，核对记录保留。');
  await until('normal visible reply and its footer mount', () => !!host.querySelector('[data-agent-conversation-message="final"] [data-user-message-actions]'));
  await untilStable('normal reply root settles', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height);
  const reply = host.querySelector<HTMLElement>('[data-agent-conversation-message="final"]')!;
  const footer = reply.querySelector<HTMLElement>('[data-user-message-actions]')!;
  const reading = { phase: capturePhase ?? 'test', width, mode, roots: host.querySelectorAll('[data-chat-root]').length,
    replyTop: reply.getBoundingClientRect().top, replyBottom: reply.getBoundingClientRect().bottom,
    footerTop: footer.getBoundingClientRect().top, footerBottom: footer.getBoundingClientRect().bottom,
    footerHeight: footer.getBoundingClientRect().height, copies: footer.querySelectorAll('[data-slot="message-copy"]').length,
    completionRows: host.querySelectorAll('[data-slot="turn-completion"]').length,
  };
  console.log(`NORMAL_FOOTER_READING ${JSON.stringify(reading)}`);
  if (capturePhase) await page.screenshot({ element: host, path: `__screenshots__/normal-${capturePhase}-${mode}-${width}.png` });
  expect(reading.roots).toBe(1);
  expect(reading.footerHeight).toBe(24);
  expect(reading.copies).toBe(1);
  expect(reading.completionRows).toBe(0);
});


it.each([{ width: 1440, mode: 'light' }, { width: 1440, mode: 'dark' }, { width: 480, mode: 'light' }, { width: 480, mode: 'dark' }])('preserves ordinary tool-only completion at $width in $mode', async ({ width, mode }) => {
  await page.viewport(width, 1000);
  const { host } = mount(width, mode, { preset: 'double', userGutter: 0, agentConversation: true }, '');
  await until('ordinary tool completion mounts', () => !!host.querySelector('[data-slot="turn-completion"]'));
  const completion = host.querySelector<HTMLElement>('[data-slot="turn-completion"]')!;
  expect(completion.getBoundingClientRect().height).toBe(16);
  expect(completion.querySelectorAll('[data-slot="message-copy"]')).toHaveLength(1);
  console.log(`ORDINARY_COMPLETION_READING ${JSON.stringify({ phase: capturePhase ?? 'test', width, mode, top: completion.getBoundingClientRect().top, height: completion.getBoundingClientRect().height })}`);
  if (capturePhase) await page.screenshot({ element: host, path: `__screenshots__/ordinary-${capturePhase}-${mode}-${width}.png` });
});


it.each([390, 1200])('aligns a reply, its artifact and the final actions at %ipx', async width => {
  await page.viewport(width, 1000);
  const writeClipboardText = vi.fn();
  const { host, state } = mount(width, 'light', { preset: 'double', userGutter: 0, agentConversation: true },
    '', { writeClipboardText });
  state.session.setBackgroundTasks({ commands: [], subagents: [] });
  state.transcript.history.seed([{
    id: 'edited', seq: 1, initiator: 'user', startedAt: 1000, endedAt: 9000, outcome: { kind: 'done' },
    items: [
      { kind: 'message', id: 'ask', seq: 0, role: 'user', text: 'Write a short note', at: 1000,
        attachments: [{ id: 'image', name: 'example.png' }] },
      { kind: 'diff', id: 'edit', seq: 1, patches: [textFilePatch('/project/notes.md', null, 'One sentence.')], status: 'done' },
      { kind: 'message', id: 'answer', seq: 2, role: 'assistant', text: 'I saved the note.', at: 8000 },
    ],
  } as TranscriptTurn]);
  const find = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  await until('the artifact and moved footer mount', () =>
    !!find('[data-slot="file-change-summary"]') && !!find('[data-slot="turn-completion"] [data-user-message-actions="answer"]'));
  await untilStable('utterance settles', () => find('[data-chat-canvas]').offsetHeight);
  const inputActions = find('[data-user-message-actions="ask"]');
  const inputBubble = find('[data-user-card="ask"]');
  const inputImage = find('[data-conversation-body="user"] [data-attachment-chip]');
  const header = find('[data-conversation-part="head"]');
  const bubble = find('[data-user-card="answer"]');
  const artifact = find('[data-slot="file-change-summary"]');
  const actions = find('[data-slot="turn-completion"] [data-user-message-actions="answer"]');
  const box = (element: HTMLElement) => element.getBoundingClientRect();
  const gap = (above: HTMLElement, below: HTMLElement) => Math.round(box(below).top - box(above).bottom);
  expect(gap(inputImage, inputBubble)).toBe(8);
  expect(box(inputBubble).right).toBe(box(inputImage).right);
  expect(box(inputActions).right).toBe(box(inputBubble).right);
  expect(gap(inputActions, header)).toBe(24);
  expect(gap(header, bubble)).toBe(8);
  expect(gap(bubble, artifact)).toBe(8);
  expect(gap(artifact, actions)).toBe(8);
  expect(box(header).left).toBe(box(bubble).left);
  expect(box(bubble).left).toBe(box(artifact).left);
  expect(box(artifact).left).toBe(box(actions).left);
  expect(box(artifact).width).toBe(Math.round(box(header).width * .86));
  expect(host.querySelectorAll('[data-user-message-actions="answer"]')).toHaveLength(1);
  const copy = actions.querySelector<HTMLElement>('[data-slot="message-copy"]')!;
  if (matchMedia('(hover: hover)').matches) {
    expect(getComputedStyle(copy).opacity).toBe('0');
    await userEvent.hover(bubble);
    await until('the reply hover reveals the moved controls', () => getComputedStyle(copy).opacity === '1');
    if (width === 390) {
      await userEvent.hover(inputBubble);
      await until('desktop controls hide after leaving the utterance', () => getComputedStyle(copy).opacity === '0');
      host.dataset.phoneShell = '';
      await until('the phone shell exposes controls with a pointer present', () => getComputedStyle(copy).opacity === '1');
    }
  }
  copy.click();
  expect(writeClipboardText).toHaveBeenCalledWith('I saved the note.');
});
