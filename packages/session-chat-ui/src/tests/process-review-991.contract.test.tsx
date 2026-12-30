/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach(dispose => dispose()));
const hook: TranscriptItem = { kind: 'session-notice', id: 'stop', seq: 4, code: 'provider-notice', title: 'Stop says: Check complete.', detail: 'Stop says: Check complete.', at: 4000 };
const bash = (command: string, seq = 2): Extract<TranscriptItem, { kind: 'execute-tool-call' }> => ({ kind: 'execute-tool-call', id: 'work', seq, toolCallId: 'work', toolName: 'Bash', command, title: command, status: 'done' });
function mount(items: TranscriptItem[], timestamped = true, phone = false) {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', phone, userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:900px;height:5000px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, commands: { conversationAgentName: () => 'Fixture agent' } });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const turn: TranscriptTurn = { id: 'review', seq: 0, initiator: 'user', ...(timestamped ? { startedAt: 1000, endedAt: 9000 } : {}),
    outcome: { kind: 'done' }, items: [{ kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Run fixture.' }, ...items] };
  state.transcript.history.seed([turn]);
  return { host, state, settle: () => untilStable('review geometry settles', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height) };
}
const reply = (text = 'Final reply.'): Extract<TranscriptItem, { kind: 'message' }> => ({ kind: 'message', id: 'answer', seq: 3, role: 'assistant', text, at: 3000 });

describe('process review boundaries', () => {
  it.each([false, true])('keeps the action and indentation at narrow widths (phone %s)', async phone => {
    const v = mount([bash('echo long-command-'.repeat(80)), reply()], true, phone);
    v.state.viewState.setCollapsed('review:process', true);
    await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
    v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    await until('the command appears', () => v.host.querySelector('[data-conversation-step="work"]') !== null);
    for (const width of [420, 900]) {
      v.host.style.width = `${width}px`;
      await v.settle();
      const action = v.host.querySelector<HTMLElement>('[data-conversation-step="work"] > button > span:nth-of-type(2)')!;
      const group = v.host.querySelector<HTMLElement>('[data-slot="tool-run"] [data-collapse-id]')!;
      const detail = v.host.querySelector<HTMLElement>('[data-conversation-step="work"] > button')!;
      expect(group.innerText).not.toContain('›');
      expect(detail.innerText).not.toContain('›');
      expect(detail.getBoundingClientRect().left - group.getBoundingClientRect().left).toBeCloseTo(24, 0);
      const icon = v.host.querySelector<HTMLElement>('[data-process-icon="execute"] svg')!;
      expect(icon.getBoundingClientRect().width).toBe(14);
      expect(detail.getBoundingClientRect().left - icon.getBoundingClientRect().right).toBeCloseTo(6, 0);
      expect(action.textContent).toBe('Ran');
      expect(action.getBoundingClientRect().width).toBeLessThanOrEqual(1);
      expect(detail.getBoundingClientRect().height).toBe(phone ? 30 : 24);
      expect(group.innerText).toContain('Ran 1 command');
    }
  });

  it.each([undefined, 'clean'])('shows only the command preview and opens its full request (output %s)', async outputText => {
    const command = "/bin/zsh -lc 'cd ../project; git status'";
    const v = mount([{ ...bash(command), outputText }, reply()], true, true);
    v.state.viewState.setCollapsed('review:process', true);
    await until('the group appears', () => !!v.host.querySelector('[data-slot="tool-run"]'));
    v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    const selector = '[data-slot="tool-call-trigger"], [data-conversation-step="work"] > button';
    await until('the summary appears', () => !!v.host.querySelector(selector));
    const row = v.host.querySelector<HTMLElement>(selector)!;
    const preview = row.querySelector<HTMLElement>('code, [data-slot="tool-call-query"]')!;
    expect(v.host.querySelectorAll('[data-process-icon="execute"]')).toHaveLength(1);
    expect(preview.textContent).toBe('git status');
    expect(preview.getBoundingClientRect().left).toBeCloseTo(row.getBoundingClientRect().left, 0);
    row.click();
    await until('the full request opens', () => !!v.host.querySelector('[data-slot="tool-call-request"]'));
    expect(v.host.querySelector('[data-slot="tool-call-request"]')!.textContent).toContain(command);
  });

  it('draws a failed command as the shared tool row: its mark at the end, a clipped command above its error', async () => {
    const failed = (command: string) => ({ ...bash(command), status: 'error' as const, outputText: 'Exit code 1\ncat: no-such-file.txt: No such file or directory' });
    const long = `cat ${'no-such-directory/'.repeat(12)}no-such-file.txt`;
    for (const [command, clipped] of [['cat no-such-file.txt', false], [long, true]] as const) {
      const v = mount([failed(command), reply()]);
      v.state.viewState.setCollapsed('review:process', true);
      await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
      v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
      // The same component an MCP failure uses (owner 2026-12-03), ❌ the step row's own drawing.
      await until('the failed command is a tool row', () => v.host.querySelector('[data-slot="tool-call"]') !== null);
      expect(v.host.querySelector('[data-conversation-step="work"]')).toBeNull();
      const trigger = v.host.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]')!;
      expect(trigger.textContent).toContain('Ran');
      expect(v.host.querySelector('[data-slot="tool-call-query"]')!.textContent).toBe(command);
      expect(trigger.lastElementChild!.getAttribute('data-slot')).toBe('tool-call-error-mark');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      trigger.click();
      await until('the error opens under the row', () => !!v.host.querySelector('[data-slot="tool-call-error"]'));
      const sections = [...v.host.querySelectorAll('[data-slot^="tool-call-"][data-slot$="error"], [data-slot="tool-call-request"]')]
        .map(section => section.getAttribute('data-slot'));
      // A command's box reads as a terminal does: what came back carries no marker.
      expect(v.host.querySelector('[data-slot="tool-call-error"]')!.textContent).toMatch(/^Exit code 1/);
      // The header already shows a short command whole; a clipped one is written in full above the error.
      expect(sections).toEqual(clipped ? ['tool-call-request', 'tool-call-error'] : ['tool-call-error']);
      if (clipped) expect(v.host.querySelector('[data-slot="tool-call-request"]')!.textContent!.replace(/\s+/g, '')).toBe(`$${long}`.replace(/\s+/g, ''));
    }
  });

  it('opens a finished command onto what it printed; one that printed nothing stays a plain step', async () => {
    for (const [output, opens] of [['src\ntests', true], ['   ', false]] as const) {
      const v = mount([{ ...bash('ls'), outputText: output }, reply()]);
      v.state.viewState.setCollapsed('review:process', true);
      await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
      v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
      await until('the command appears', () => !!v.host.querySelector('[data-slot="tool-call-trigger"], [data-conversation-step="work"]'));
      expect(!!v.host.querySelector('[data-slot="tool-call-trigger"]')).toBe(opens);
      if (!opens) continue;
      expect(v.host.textContent).not.toContain('tests');
      v.host.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]')!.click();
      await until('the output opens under the row', () => !!v.host.querySelector('[data-slot="tool-call-result"]'));
      expect(v.host.querySelector('[data-slot="tool-call-result"]')!.textContent).toContain('tests');
      expect(v.host.querySelector('[data-slot="tool-call-error-mark"]')).toBeNull();
    }
  });

  it('opens a command whose output sits only in its terminal capture, as it does while the reply runs', async () => {
    for (const status of ['done', 'error'] as const) {
      const v = mount([{ ...bash('ls'), terminalId: 'term', status }, reply()]);
      v.state.session.setTerminals([{ terminalId: 'term', owner: 'agent', canKill: false, command: 'ls', args: [], cwd: '/',
        output: status === 'done' ? 'src\ntests' : 'Exit code 1\nls: tests: No such file or directory', truncated: false, exitStatus: null }]);
      // The running turn, as it arrives: the step has no output of its own yet.
      v.state.transcript.history.seed([]);
      v.state.transcript.activeTurn.set({ id: 'live', seq: 0, initiator: 'user', startedAt: 1000, items: [{ ...bash('ls'), terminalId: 'term', status }] });
      await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
      v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
      await until('the command appears', () => !!v.host.querySelector('[data-slot="tool-call-trigger"], [data-conversation-step="work"]'));
      v.host.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]')!.click();
      const box = status === 'done' ? 'tool-call-result' : 'tool-call-error';
      await until('the output opens under the row', () => !!v.host.querySelector(`[data-slot="${box}"]`));
      expect(v.host.querySelector(`[data-slot="${box}"]`)!.textContent).toContain('tests');
    }
  });

  it('keeps a command opened while it ran open when it finishes with output', async () => {
    const command = "printf 'first\\n'\nprintf 'second\\n'";
    const v = mount([]);
    v.state.transcript.history.seed([]);
    const set = (step: Partial<ReturnType<typeof bash>>) => v.state.transcript.activeTurn.set({ id: 'live', seq: 0, initiator: 'user', startedAt: 1000,
      items: [{ ...bash(command), ...step } as TranscriptItem] });
    set({ status: 'running' });
    await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
    v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    await until('the command appears', () => !!v.host.querySelector('[data-conversation-step="work"] > button'));
    v.host.querySelector<HTMLElement>('[data-conversation-step="work"] > button')!.click();
    await until('the whole command opens under it', () => !!v.host.querySelector('[data-slot="tool-call-request"]'));
    set({ status: 'done', outputText: 'first\nsecond' });
    await until('the finished command is a tool row', () => !!v.host.querySelector('[data-slot="tool-call-trigger"]'));
    await v.settle();
    expect(v.host.querySelector('[data-slot="tool-call-trigger"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(v.host.querySelector('[data-slot="tool-call-result"]')!.textContent).toContain('second');
  });

  it('opens a finished command whose output arrived only as raw output', async () => {
    for (const live of [false, true]) {
      const step = { ...bash('ls'), rawOutput: 'src\ntests' };
      const v = mount(live ? [] : [step, reply()]);
      if (live) {
        v.state.transcript.history.seed([]);
        v.state.transcript.activeTurn.set({ id: 'live', seq: 0, initiator: 'user', startedAt: 1000, items: [step] });
      } else v.state.viewState.setCollapsed('review:process', true);
      await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
      v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
      await until('the command appears', () => !!v.host.querySelector('[data-slot="tool-call-trigger"], [data-conversation-step="work"]'));
      v.host.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]')!.click();
      await until('the output opens under the row', () => !!v.host.querySelector('[data-slot="tool-call-result"]'));
      expect(v.host.querySelector('[data-slot="tool-call-result"]')!.textContent).toContain('tests');
    }
  });

  it('hangs a wrapped failure line under its text, not back at the marker', async () => {
    const reason = `cat: ${'no-such-directory/ '.repeat(30)}no-such-file.txt: No such file or directory`;
    const v = mount([{ ...bash('cat no-such-file.txt'), status: 'error' as const, outputText: `Exit code 1\n${reason}` }, reply()]);
    v.state.viewState.setCollapsed('review:process', true);
    await until('the summary appears', () => v.host.querySelector('[data-slot="tool-run"]') !== null);
    v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    await until('the failed command is a tool row', () => v.host.querySelector('[data-slot="tool-call-trigger"]') !== null);
    v.host.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]')!.click();
    await until('the reason opens', () => (v.host.querySelector('[data-slot="tool-call-error"]')?.children.length ?? 0) === 2);
    await v.settle();
    const [first, wrapped] = [...v.host.querySelector('[data-slot="tool-call-error"]')!.children] as HTMLElement[];
    const lefts = (line: HTMLElement) => { const range = document.createRange(); range.selectNodeContents(line);
      // One left edge per visual line: a line's leading text fragment, ❌ its trailing spaces or end-of-line caret.
      const byLine = new Map<number, number>();
      for (const rect of range.getClientRects()) if (rect.width > 0) byLine.set(Math.round(rect.top), Math.min(byLine.get(Math.round(rect.top)) ?? Infinity, Math.round(rect.left)));
      return [...byLine.entries()].sort(([a], [b]) => a - b).map(([, left]) => left); };
    const marker = lefts(first)[0];
    const column = parseFloat(getComputedStyle(first).paddingLeft) / 2;
    const visual = lefts(wrapped);
    // The reason's own line opens at the marker's column with two spaces; every part it wraps onto starts under the text.
    expect(visual.length).toBeGreaterThan(1);
    expect(Math.abs(visual[0] - marker)).toBeLessThanOrEqual(1);
    expect(column).toBeGreaterThan(3);
    for (const left of visual.slice(1)) expect(Math.abs(left - (marker + 2 * column))).toBeLessThanOrEqual(1);
    expect(wrapped.scrollWidth).toBeLessThanOrEqual(wrapped.clientWidth + 1);
  });

  it('does not create a trailing segment for a Stop with no continuation', async () => {
    const v = mount([reply('Important reply. '.repeat(100)), hook]);
    await until('the reply appears', () => v.host.querySelector('[data-user-card="answer"]') !== null);
    expect(v.host.querySelectorAll('[data-conversation-part="head"]')).toHaveLength(1);
    expect(v.host.querySelector('[data-conversation-terminal-reason]')).toBeNull();
    v.state.viewState.setCollapsed('review:process', true);
    await until('the hook is counted in the same segment', () => /1 hook/i.test(v.host.textContent ?? ''));
  });

  it('omits elapsed time for a replay Stop segment without authentic timestamps', async () => {
    const v = mount([{ ...reply('Before Stop.'), seq: 1, at: undefined }, { ...hook, seq: 2, at: undefined },
      { ...bash('echo continued', 3), at: undefined }, { ...reply(), id: 'after', seq: 4, at: undefined }], false);
    await until('both replay replies appear', () => v.host.querySelectorAll('[data-conversation-part="head"]').length === 2);
    const heads = [...v.host.querySelectorAll<HTMLElement>('[data-conversation-process]')];
    expect(heads).toHaveLength(2);
    for (const head of heads) expect(head.textContent).not.toMatch(/\d+s/);
    expect(heads[1].textContent).toContain('1 step');
  });

  it.each([false, true])('preserves a long sent reply before Stop, with continuation=%s', async continuation => {
    const text = 'A sent reply that must remain readable. '.repeat(70);
    const send: TranscriptItem = { kind: 'mcp-tool-call', id: 'send', seq: 1, toolCallId: 'send', title: 'message_send', toolName: 'mcp__gugu__message_send', server: 'gugu', tool: 'message_send', status: 'done',
      rawInput: JSON.stringify({ chat_id: 'other', text }), outputText: 'sent (id=msg:00000000-0000-4000-8000-000000000991)', at: 2000, completedAt: 3000 };
    const v = mount([send, hook,
      ...(continuation ? [bash('echo continued', 5), { ...reply(), seq: 6 }] : [])]);
    await until('the sent bubble appears', () => v.host.querySelector('[data-user-card*="send:sent:"]') !== null);
    const bubble = v.host.querySelector<HTMLElement>('[data-user-card*="send:sent:"]')!;
    expect(bubble.offsetHeight).toBeGreaterThan(252);
    expect(v.host.querySelectorAll('[data-conversation-part="head"]')).toHaveLength(continuation ? 2 : 1);
  });

  it('does not disclose or duplicate short narration or a fully visible command', async () => {
    const v = mount([{ kind: 'message', id: 'short', seq: 1, role: 'assistant', text: 'Short visible fact.' }, bash('echo short'), reply()]);
    v.state.viewState.setCollapsed('review:process', true);
    await until('the short narration appears', () => v.host.querySelector('[data-conversation-narration="short"]') !== null);
    const button = v.host.querySelector<HTMLButtonElement>('[data-conversation-narration="short"] button')!;
    expect(button.disabled).toBe(true);
    expect(getComputedStyle(button).cursor).not.toBe('pointer');
    button.click();
    expect(v.host.querySelectorAll('[data-conversation-narration="short"]')).toHaveLength(1);
    v.state.viewState.setCollapsed('review:process', true);
    v.host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    await until('the short command appears', () => v.host.querySelector('[data-conversation-step="work"]') !== null);
    const command = v.host.querySelector<HTMLButtonElement>('[data-conversation-step="work"] > button')!;
    expect(command.disabled).toBe(true);
    expect(getComputedStyle(command).cursor).not.toBe('pointer');
  });
});
