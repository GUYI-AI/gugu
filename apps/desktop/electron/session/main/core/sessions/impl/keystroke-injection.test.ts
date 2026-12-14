import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pty, PtyExitInfo } from '@main/core/pty/pty';
import { forgetPtyOutput, ptyOutputActivity, recordPtyOutput } from '@main/core/pty/pty-output-activity';
import type { Session } from '@shared/core/sessions/sessions';
import {
  injectSessionMessageWhenReady,
  injectSystemBootstrapWhenReady,
  planSystemBootstrap,
  setPtyStartupGate,
} from './keystroke-injection';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { writeTerminalInput } from '@main/core/pty/terminal-input';
import { spawnLocalPty } from '@main/core/pty/local-pty';

const agentRow = vi.hoisted(() => ({ cache: {} as Record<string, unknown> }));
// The roster read is faked; birthChatSeat, which reads the row, is the real one.
vi.mock('@main/core/sessionpage/sessionpage-session-agent', async (importOriginal) => ({
  ...await importOriginal<typeof import('@main/core/sessionpage/sessionpage-session-agent')>(),
  localAgentForSession: async () => ({ cache: agentRow.cache }),
}));

function session(providerId: Session['providerId']): Session {
  return {
    id: 'conv-1',
    projectId: 'proj-1',
    providerId,
    title: '',
    lastInteractedAt: null,
  };
}

function ptyDouble() {
  const write = vi.fn();
  let dataHandler: ((data: string) => void) | undefined;
  const exitHandlers: Array<(info: PtyExitInfo) => void> = [];
  const pty = {
    isWritable: () => true,
    write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: (handler: (data: string) => void) => { dataHandler = handler; },
    onExit: (handler: (info: PtyExitInfo) => void) => { exitHandlers.push(handler); },
  } as unknown as Pty;
  return {
    pty,
    write,
    emitData: (data: string) => dataHandler?.(data),
    emitExit: () => { for (const handler of exitHandlers) handler({ exitCode: 0, signal: undefined }); },
  };
}

/** What the engine's hooks said: taken already, or a start still to come (`take`); `firstTurn`: it was given one. */
function engineInput(taken = false, firstTurn = false) {
  let take!: () => void;
  const edge = new Promise<void>((resolve) => { take = resolve; });
  if (taken) take();
  return {
    hasTakenInput: () => taken,
    whenInputTaken: () => edge,
    awaitsFirstTurn: () => firstTurn && !taken,
    take: () => { taken = true; take(); },
  };
}

describe('injectSessionMessageWhenReady', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('accepts an ordinary message after the TUI becomes quiet', async () => {
    const target = ptyDouble();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm1', text: 'Fix the bug' },
    });
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm1' });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('Fix the bug\r');
  });

  it('uses native PTY control for argv-capable providers after startup too', async () => {
    const target = ptyDouble();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm2', text: 'later message' },
    });
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm2' });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('later message\r');
  });

  it('writes an ordinary message immediately while the PTY is active', async () => {
    const target = ptyDouble();
    const bootstrap = injectSystemBootstrapWhenReady({
      pty: target.pty,
      session: session('opencode'),
      text: 'system bootstrap',
    });
    // The roster read for the chat context resolves first; the injector then waits for a quiet TUI.
    await vi.advanceTimersByTimeAsync(0);
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(bootstrap).resolves.toBeUndefined();
    target.write.mockClear();

    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-immediate', text: 'mid-turn message' },
    });

    // No quiet window to wait for; only OpenCode's declared separation after the bootstrap's submit key.
    await vi.advanceTimersByTimeAsync(30);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-immediate' });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('mid-turn message\r');
  });

  it('clears one-time readiness when the PTY exits', async () => {
    const target = ptyDouble();
    const bootstrap = injectSystemBootstrapWhenReady({
      pty: target.pty,
      session: session('opencode'),
      text: 'system bootstrap',
    });
    // The roster read for the chat context resolves first; the injector then waits for a quiet TUI.
    await vi.advanceTimersByTimeAsync(0);
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(bootstrap).resolves.toBeUndefined();
    target.write.mockClear();

    const beforeExit = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-before-exit', text: 'direct before exit' },
    });
    await vi.advanceTimersByTimeAsync(30);
    await expect(beforeExit).resolves.toEqual({ status: 'accepted', messageId: 'm-before-exit' });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('direct before exit\r');

    target.emitExit();
    const afterExit = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-after-exit', text: 'new PTY message' },
    });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('direct before exit\r');
    target.emitData('new PTY output');
    await vi.advanceTimersByTimeAsync(900);
    await expect(afterExit).resolves.toEqual({ status: 'accepted', messageId: 'm-after-exit' });
    expect(target.write).toHaveBeenCalledWith('new PTY message\r');
  });

  it('inherits the bounded max-wait readiness decision only once', async () => {
    const target = ptyDouble();
    const first = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-max-wait', text: 'first message' },
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(first).resolves.toEqual({ status: 'accepted', messageId: 'm-max-wait' });
    target.write.mockClear();

    const second = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-after-max-wait', text: 'second message' },
    });
    // Right behind the first message's submit key: only OpenCode's declared separation stands between them.
    await vi.advanceTimersByTimeAsync(29);
    expect(target.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toEqual({ status: 'accepted', messageId: 'm-after-max-wait' });
    expect(target.write).toHaveBeenCalledExactlyOnceWith('second message\r');
  });

  it('keeps multiline input as one bracketed-paste command', async () => {
    const target = ptyDouble();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm3', text: 'line one\nline two' },
    });
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm3' });
    expect(target.write).toHaveBeenCalledWith('\x1b[200~line one\nline two\x1b[201~\r');
  });

  it('writes Kimi keystrokes one character at a time before the separated CR submit', async () => {
    const target = ptyDouble();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('kimi'),
      message: { id: 'm-kimi', text: 'marker' },
    });
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(849);
    expect(target.write.mock.calls.every(([value]) => typeof value === 'string' && value.length <= 1)).toBe(true);
    expect(target.write.mock.calls.at(-1)?.[0]).not.toBe('\r');
    expect(target.write.mock.calls.length).toBeGreaterThan(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(target.write.mock.calls.at(-1)?.[0]).toBe('\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-kimi' });
  });

  // ── #5558 就绪闸读的是事实,不是「有没有人注入过」 ───────────────────────────────
  //
  // 这三格钉的是同一件事的三个分支。⚠️ 三格在**旧行为下都会红**(旧代码只在收到 `onData` 之后才装
  // 静默臂,所以对一条「已经静了」的 PTY 只能等满 MAX_WAIT_MS=15_000):
  //  · 第一格:不推进时间就断言已写出 —— 旧行为下 0 次写;
  //  · 第二格:300ms 就该写 —— 旧行为下要 15_000ms;
  //  · 第三格:反向 —— 事实缺席时**不许**抢跑(它保证前两格不是靠「一律立刻写」蒙过的)。

  it('injects at once when the registry already saw this PTY produce output and go quiet', async () => {
    const target = ptyDouble();
    // 事实的写入者是 registry 那个 onData;这里直接写它,模拟「TUI 早就画完、正停在输入框等输入」
    // —— 用户从聊天页发第一条 DM 时最常见的状态(#5558 实测 pi 15 348ms / copilot 15 314ms)。
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-settled', text: 'from the chat page' },
    });
    // ⚠️ 不推进时间(只让排队的写入落下):旧行为下这里必须是 0 次写。
    await vi.advanceTimersByTimeAsync(0);
    expect(target.write).toHaveBeenCalledExactlyOnceWith('from the chat page\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-settled' });
  });

  it('finishes the quiet window the PTY already started instead of waiting for another byte', async () => {
    const target = ptyDouble();
    // 500ms 前出过字,而**那就是最后一个字节** ⇒ 再也不会有 onData 来装静默臂。
    recordPtyOutput(target.pty, Date.now() - 500);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-partial', text: 'mid startup' },
    });
    await vi.advanceTimersByTimeAsync(299);
    expect(target.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);            // 800 - 500 = 300ms,补差的那一段
    expect(target.write).toHaveBeenCalledExactlyOnceWith('mid startup\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-partial' });
  });

  it('writes at once once the engine reported a turn start, though its spinner never lets the PTY go quiet', async () => {
    const target = ptyDouble();
    // A busy TUI whose first turn came on the command line: output every few ms, never a quiet window.
    recordPtyOutput(target.pty, Date.now());
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-busy', text: 'while it works' },
      engineInput: engineInput(true),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(target.write).toHaveBeenCalledExactlyOnceWith('while it works\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-busy' });
  });

  it('wakes a message already waiting when the engine reports its turn start only afterwards', async () => {
    const target = ptyDouble();
    // OpenCode posts its session before its start; Qwen's SessionStart and UserPromptSubmit are separate hooks.
    // A message handed over between the two waits here while the spinner keeps the PTY busy.
    recordPtyOutput(target.pty, Date.now());
    const engine = engineInput(false);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-late-start', text: 'before the start' },
      engineInput: engine,
    });
    const spinner = setInterval(() => target.emitData('.'), 20);
    await vi.advanceTimersByTimeAsync(10);
    expect(target.write).not.toHaveBeenCalled();
    engine.take();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.write).toHaveBeenCalledExactlyOnceWith('before the start\r');
    clearInterval(spinner);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-late-start' });
  });

  it('does not take a quiet TUI for ready while the engine still has its first turn to take', async () => {
    const target = ptyDouble();
    // OpenCode drew its TUI and went quiet before starting the turn given on its command line; what is typed
    // into it then is cleared when that turn starts.
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const engine = engineInput(false, true);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-before-first-turn', text: 'right after creation' },
      engineInput: engine,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(target.write).not.toHaveBeenCalled();
    engine.take();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.write).toHaveBeenCalledExactlyOnceWith('right after creation\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-before-first-turn' });
  });

  it('fails the message visibly, writing nothing, when a first turn it awaits never starts', async () => {
    const target = ptyDouble();
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const engine = engineInput(false, true);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-never-started', text: 'to an engine that never came up' },
      engineInput: engine,
    });
    const outcome = accepted.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('did not start the first turn');
    expect((error as { deliveryRejectedBeforeAdmission?: boolean }).deliveryRejectedBeforeAdmission).toBe(true);
    // A start that comes later does not write it after all.
    engine.take();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(target.write).not.toHaveBeenCalled();
  });

  it('types a message after the line the person is typing, as its own submit', async () => {
    const target = ptyDouble();
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const type = (data: string) => writeTerminalInput({ pty: target.pty, data, submitSeparationMs: 0 });
    for (const key of 'draft-') await type(key);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-draft', text: 'message' },
      engineInput: engineInput(true),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(target.write.mock.calls.map(([data]) => data).join('|')).toBe('d|r|a|f|t|-');
    await type('\r');
    // OpenCode reads an Enter and what follows within ~10 ms as one line (#5588): the message keeps its
    // declared separation after the person's submit key.
    await vi.advanceTimersByTimeAsync(29);
    expect(target.write.mock.calls.map(([data]) => data).join('|')).toBe('d|r|a|f|t|-|\r');
    await vi.advanceTimersByTimeAsync(1);
    expect(target.write.mock.calls.map(([data]) => data).join('|')).toBe('d|r|a|f|t|-|\r|message\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-draft' });
  });

  it('still waits for the first byte when the PTY has produced no output at all', async () => {
    const target = ptyDouble();
    forgetPtyOutput(target.pty);
    expect(ptyOutputActivity(target.pty)).toBeNull();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm-silent', text: 'before any frame' },
    });
    // 事实缺席 = 这条 PTY 一个字节都没出过 ⇒ ❌ 不许抢跑到一个还没画出输入框的 TUI 里。
    await vi.advanceTimersByTimeAsync(5_000);
    expect(target.write).not.toHaveBeenCalled();
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(800);
    expect(target.write).toHaveBeenCalledExactlyOnceWith('before any frame\r');
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-silent' });
  });

  it('returns an explicit rejection when the PTY exits before accepting any bytes', async () => {
    const target = ptyDouble();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm4', text: 'still pending' },
    });
    target.emitExit();
    await expect(accepted).resolves.toEqual({ status: 'not-ready' });
    expect(target.write).not.toHaveBeenCalled();

    const retry = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('opencode'),
      message: { id: 'm4-retry', text: 'retry after replacement' },
    });
    expect(target.write).not.toHaveBeenCalled();
    target.emitData('replacement ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(retry).resolves.toEqual({ status: 'accepted', messageId: 'm4-retry' });
  });
});

describe('planSystemBootstrap', () => {
  it.each(['argv', 'stdin-pipe'] as const)('%s gives system bytes only to buildCommand', (transport) => {
    expect(planSystemBootstrap('system bytes', transport)).toEqual({ commandText: 'system bytes' });
  });

  it('gives keystroke system bytes only to the runtime-ready injector', () => {
    expect(planSystemBootstrap('system bytes', 'keystroke')).toEqual({ readyText: 'system bytes' });
  });

  it('fails loud when system bytes have no declared transport', () => {
    expect(() => planSystemBootstrap('system bytes', 'none'))
      .toThrow('system bootstrap requires a declared prompt transport');
  });

  it('does not create either owner for empty bootstrap', () => {
    expect(planSystemBootstrap('  ', 'none')).toEqual({});
  });
});

describe('startup gate(首句走 local-session 的家:门开之前写进 pty 的一切都等着)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function multiExitPty() {
    const write = vi.fn();
    const exits: Array<(info: PtyExitInfo) => void> = [];
    const pty = {
      isWritable: () => true,
      write,
      resize: vi.fn(),
      kill: vi.fn(),
      onData: vi.fn(),
      onExit: (handler: (info: PtyExitInfo) => void) => { exits.push(handler); },
    } as unknown as Pty;
    return { pty, write, exit: () => { for (const handler of exits) handler({ exitCode: 0, signal: undefined }); } };
  }

  it('holds messages until the host opens the gate, then injects them in order', async () => {
    const target = multiExitPty();
    // 输出活动早已静下来 ⇒ 没有门时会立刻写;有门就得等门。
    recordPtyOutput(target.pty);
    await vi.advanceTimersByTimeAsync(1_000);
    let open!: () => void;
    setPtyStartupGate(target.pty, new Promise<void>((resolve) => { open = resolve; }));
    const first = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('antigravity'),
      message: { id: 'm1', text: 'first turn' },
    });
    const second = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('antigravity'),
      message: { id: 'm2', text: 'queued' },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(target.write).not.toHaveBeenCalled();
    open();
    await expect(first).resolves.toEqual({ status: 'accepted', messageId: 'm1' });
    await expect(second).resolves.toEqual({ status: 'accepted', messageId: 'm2' });
    expect(target.write.mock.calls.map(([data]) => data)).toEqual(['first turn\r', 'queued\r']);
    forgetPtyOutput(target.pty);
  });

  it('answers not-ready when the process exits before the gate opens', async () => {
    const target = multiExitPty();
    setPtyStartupGate(target.pty, new Promise<void>(() => {}));
    const pending = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('antigravity'),
      message: { id: 'm1', text: 'first turn' },
    });
    target.exit();
    await expect(pending).resolves.toEqual({ status: 'not-ready' });
    expect(target.write).not.toHaveBeenCalled();
  });
});

describe('injectSystemBootstrapWhenReady chat context (#2347)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function bootstrapText(cache: Record<string, unknown>, bornInChatId?: string): Promise<string> {
    agentRow.cache = cache;
    const target = ptyDouble();
    const bootstrap = injectSystemBootstrapWhenReady({
      pty: target.pty,
      session: { ...session('opencode'), ...(bornInChatId ? { bornInChatId } : {}) },
      text: 'system bootstrap',
    });
    // The roster read resolves first; the injector then waits for a quiet TUI.
    await vi.advanceTimersByTimeAsync(0);
    target.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(bootstrap).resolves.toBeUndefined();
    return target.write.mock.calls.map(([data]) => String(data)).join('');
  }

  it('claims membership only for a landed identity that recorded the chat', async () => {
    const chat = { sessionpage_group_chat_id: 'group-1' };
    const pending = await bootstrapText({ ...chat, sessionpage_cloud_identity_state: 'pending' });
    expect(pending).toContain('group-1');
    expect(pending).not.toContain('is a member of it');
    expect(pending).toContain('profile_whoami');
    expect(await bootstrapText({ ...chat, sessionpage_cloud_identity_state: 'ready' })).toContain('is a member of it');
    // Rows written before cloud identity states existed landed long ago.
    expect(await bootstrapText(chat)).toContain('is a member of it');
  });

  it('a refused join leaves no chat on the row: the block still names the chat it was created in, unconfirmed', async () => {
    const text = await bootstrapText({ sessionpage_group_chat_id: '', sessionpage_cloud_identity_state: 'ready' }, 'group-1');
    expect(text).toContain('group-1');
    expect(text).toContain('profile_whoami');
    expect(text).not.toContain('is a member of it');
  });

  it('a session created in no chat gets no chat block', async () => {
    expect(await bootstrapText({})).not.toContain('gugu_chat_context');
  });
});

// Both injection paths (wait-for-quiet and already-settled) resolve the same delivery plan and the same
// keystroke submit. These pin that shared part on BOTH paths, so a single copy must behave like the two.
describe('delivery plan and submit, on the waiting and the settled path', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const noEncodingMessage = () => {
    const reason = (getPlugin('hermes').capabilities.prompt as { kind: string; reason?: string }).reason;
    expect(reason).toBeTruthy();
    return 'provider hermes declares no local message encoding — this terminal (session-TUI) '
      + `session cannot receive injected messages: ${reason}`
      + " Use this harness's ACP leg instead (turn Chat UI on when creating the agent).";
  };

  it('rejects a provider with no local message encoding before any byte, while waiting for the TUI', async () => {
    const target = ptyDouble();
    forgetPtyOutput(target.pty);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('hermes'),
      message: { id: 'm-none-wait', text: 'hello' },
    });
    await expect(accepted).rejects.toThrow(noEncodingMessage());
    expect(target.write).not.toHaveBeenCalled();
  });

  it('rejects a provider with no local message encoding before any byte, once the PTY has settled', async () => {
    const target = ptyDouble();
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('hermes'),
      message: { id: 'm-none-settled', text: 'hello' },
    });
    await expect(accepted).rejects.toThrow(noEncodingMessage());
    expect(target.write).not.toHaveBeenCalled();
  });

  it('writes Kimi keystrokes at once on a settled PTY and submits CR after the declared delay', async () => {
    const target = ptyDouble();
    recordPtyOutput(target.pty, Date.now() - 60_000);
    const beforeAdmission = vi.fn();
    const accepted = injectSessionMessageWhenReady({
      pty: target.pty,
      session: session('kimi'),
      message: { id: 'm-kimi-settled', text: 'marker' },
      beforeAdmission,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(target.write.mock.calls.length).toBeGreaterThan(2);
    expect(target.write.mock.calls.every(([value]) => typeof value === 'string' && value.length <= 1)).toBe(true);
    expect(target.write.mock.calls.at(-1)?.[0]).not.toBe('\r');
    expect(beforeAdmission).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(target.write.mock.calls.at(-1)?.[0]).not.toBe('\r');
    await vi.advanceTimersByTimeAsync(1);
    expect(target.write.mock.calls.at(-1)?.[0]).toBe('\r');
    expect(beforeAdmission).toHaveBeenCalledTimes(2);
    await expect(accepted).resolves.toEqual({ status: 'accepted', messageId: 'm-kimi-settled' });
  });

  it('asks beforeAdmission twice around a Kimi submit while waiting, and once for a paste', async () => {
    const kimi = ptyDouble();
    const kimiAdmission = vi.fn();
    const kimiAccepted = injectSessionMessageWhenReady({
      pty: kimi.pty,
      session: session('kimi'),
      message: { id: 'm-kimi-wait', text: 'marker' },
      beforeAdmission: kimiAdmission,
    });
    kimi.emitData('ready');
    await vi.advanceTimersByTimeAsync(800);
    expect(kimiAdmission).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(kimiAdmission).toHaveBeenCalledTimes(2);
    await expect(kimiAccepted).resolves.toEqual({ status: 'accepted', messageId: 'm-kimi-wait' });

    const paste = ptyDouble();
    recordPtyOutput(paste.pty, Date.now() - 60_000);
    const pasteAdmission = vi.fn();
    await expect(injectSessionMessageWhenReady({
      pty: paste.pty,
      session: session('opencode'),
      message: { id: 'm-paste', text: 'one line' },
      beforeAdmission: pasteAdmission,
    })).resolves.toEqual({ status: 'accepted', messageId: 'm-paste' });
    expect(pasteAdmission).toHaveBeenCalledTimes(1);
    expect(paste.write).toHaveBeenCalledExactlyOnceWith('one line\r');
  });

  it('rejects with the beforeAdmission error and writes nothing, on both paths', async () => {
    const refusal = new Error('admission closed');
    const refuse = () => { throw refusal; };

    const settled = ptyDouble();
    recordPtyOutput(settled.pty, Date.now() - 60_000);
    await expect(injectSessionMessageWhenReady({
      pty: settled.pty,
      session: session('opencode'),
      message: { id: 'm-refused-settled', text: 'hello' },
      beforeAdmission: refuse,
    })).rejects.toBe(refusal);
    expect(settled.write).not.toHaveBeenCalled();

    const waiting = ptyDouble();
    forgetPtyOutput(waiting.pty);
    const outcome = injectSessionMessageWhenReady({
      pty: waiting.pty,
      session: session('opencode'),
      message: { id: 'm-refused-wait', text: 'hello' },
      beforeAdmission: refuse,
    }).then(() => 'accepted', (error: unknown) => error);
    waiting.emitData('ready');
    await vi.advanceTimersByTimeAsync(900);
    await expect(outcome).resolves.toBe(refusal);
    expect(waiting.write).not.toHaveBeenCalled();
  });
});

describe('a message to a PTY that was just detached', () => {
  it('answers not-ready with no bytes written, before the exit callback has come', async () => {
    // `detachAll` kills each PTY and unregisters it at once; the exit callback comes when the process is reaped.
    const pty = spawnLocalPty({
      id: 'keystroke-detached',
      command: process.execPath,
      args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"],
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
      cols: 80,
      rows: 24,
    });
    await new Promise<void>((resolve) => pty.onData((data) => { if (data.includes('ready')) resolve(); }));
    const exited = new Promise<void>((resolve) => pty.onExit(() => resolve()));
    const write = vi.spyOn(pty, 'write');
    pty.kill();
    await expect(injectSessionMessageWhenReady({
      pty,
      session: session('opencode'),
      message: { id: 'm-detached', text: 'after detach' },
      engineInput: engineInput(true),
    })).resolves.toEqual({ status: 'not-ready' });
    expect(write).not.toHaveBeenCalled();
    await exited;
  });
});
