import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@gugu/session-core/acp';
import type { SessionWriteTarget } from './write-bridge';

/**
 * 手机往一条 ACP 会话里回话:引擎活着直接投;不活先唤醒再投;没接唤醒通道就如实报。
 *
 * owner 2026-09-06 真机:app 重启过之后,手机回复任何一条老会话都报「这条没发出去 <会话id>
 * (send_failed)」—— 运行时里已经没有这条会话。桌面端点进去会自动唤醒,手机端不该少这一步。
 * 三条判据各防一种失败:活着却唤醒(重复拉起)/ 不活却不唤醒(回到那条 send_failed)/
 * 没通道却假装投出去。
 */
const state = vi.hoisted(() => ({
  summaries: {} as Record<string, SessionSummary>,
  calls: [] as string[],
  /** 终端腿:sendMessage 前 N 次抛「不活」(真实的 sendMessage 已经唤醒过、仍没起来)。 */
  ptyNotLiveTimes: 0,
  sentParams: [] as unknown[],
  sendStatus: 'accepted' as 'accepted' | 'queued' | 'outcome-unknown',
  /** sendMessage 收到的正文。 */
  sentTexts: [] as string[],
  /** 取消键写进 pty 的结果;默认写进去了。 */
  cancelResult: { success: true, data: { written: 1 } } as unknown,
  warnings: [] as unknown[],
  /** session-life's queue entry: what an ACP reply hands over. */
  enqueued: [] as unknown[],
}));
vi.mock('@main/core/sessions/session-life', () => ({
  sessionLife: () => ({ stopTurn: (id: string) => state.calls.push(`stop:${id}`), enqueue: (input: unknown) => { state.enqueued.push(input); return { seq: 1, state: 'queued' }; } }),
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: (_msg: string, data: unknown) => state.warnings.push(data), info: () => {}, error: () => {} } }));

vi.mock('@main/core/acp/runtime-process/host', () => ({
  getAcpRuntimeClient: async () => ({
    promptDetached: async () => { throw new Error('Mobile text must use the session message router'); },
  }),
}));
vi.mock('@main/core/acp/session-summary-reader', () => ({
  readAcpSessionSummaries: async () => state.summaries,
}));
vi.mock('@main/core/sessions/sendMessage', () => ({
  sendMessage: async (params: { text: string }) => {
    state.calls.push('send');
    state.sentParams.push(params);
    state.sentTexts.push(params.text);
    if (state.ptyNotLiveTimes > 0) {
      state.ptyNotLiveTimes -= 1;
      throw Object.assign(new Error('[SESSION_DIRECT_NOT_LIVE] target session is not live: conv-1'), {
        code: 'SESSION_DIRECT_NOT_LIVE',
      });
    }
    return { id: 'm1', status: state.sendStatus };
  },
}));

const bridge = await import('./write-bridge');

const target = {
  id: 'conv-1',
  runtime: 'acp',
  projectId: 'p',
} as unknown as SessionWriteTarget;

function summary(lifecycle: string): SessionSummary {
  return { sessionId: 'conv-1', lifecycle } as unknown as SessionSummary;
}

const ptyTarget = { ...target, runtime: 'pty' } as unknown as SessionWriteTarget;

beforeEach(() => {
  state.summaries = {};
  state.calls = [];
  state.ptyNotLiveTimes = 0;
  state.sentTexts = [];
  state.sentParams = [];
  state.sendStatus = 'accepted';
  state.warnings = [];
  state.enqueued = [];
  state.cancelResult = { success: true, data: { written: 1 } };
  bridge.setSessionWake(null);
  bridge.setSessionCancel(null);
});

// #6546 冷着的终端腿由 session-direct 的路由自己唤醒再投;写侧只走 sendMessage 这一条路。
describe('终端腿(pty)回话:唤醒归 session-direct 的路由', () => {
  it('活着 → 一次投出去', async () => {
    const result = await bridge.deliverSessionText(ptyTarget, { text: '继续' });
    expect(state.calls).toEqual(['send']);
    expect(result.accepted).toBe('started');
  });

  it('路由唤醒过仍不活 → 原样抛(带原因),❌ 写侧再拉一遍', async () => {
    state.ptyNotLiveTimes = 1;
    await expect(bridge.deliverSessionText(ptyTarget, { text: '继续' })).rejects.toMatchObject({
      code: 'SESSION_DIRECT_NOT_LIVE',
    });
    expect(state.calls).toEqual(['send']);
  });
});

describe('mobile ACP replies go into the session queue (custody)', () => {
  it('keeps explicit send-now steering in the same durable input without changing ordinary sends', async () => {
    await bridge.deliverSessionText(target, { text: 'now', clientMessageId: 'steered-input', steerIfBusy: true });
    await bridge.deliverSessionText(target, { text: 'later', clientMessageId: 'ordinary-input' });
    expect(state.enqueued).toEqual([
      expect.objectContaining({ messageId: 'steered-input', delivery: { queue: true, origin: 'manual', steerIfBusy: true } }),
      expect.objectContaining({ messageId: 'ordinary-input', delivery: { queue: true, origin: 'manual' } }),
    ]);
    // A terminal agent reads typed input at its own tool boundary: an insert is an ordinary delivery there.
    await bridge.deliverSessionText(ptyTarget, { text: 'now', clientMessageId: 'terminal-insert', steerIfBusy: true });
    expect(state.calls).toEqual(['send']);
  });
  it('admits a caption and its image as one manual input, including image-only input', async () => {
    const attachments = [{ type: 'attachment' as const, id: 'image-a', mimeType: 'image/png' as const, name: 'a.png' }];
    await bridge.deliverSessionText(target, { text: 'caption', clientMessageId: 'input-with-image', attachments });
    expect(state.enqueued).toEqual([{ sessionId: 'conv-1', messageId: 'input-with-image', text: 'caption', kind: 'session-direct',
      delivery: { queue: true, origin: 'manual', attachments } }]);
    await bridge.deliverSessionText(target, { text: '', clientMessageId: 'image-only', attachments });
    expect(state.enqueued).toHaveLength(2);
    await expect(bridge.deliverSessionText(ptyTarget, { text: 'caption', clientMessageId: 'bad-terminal-image', attachments })).rejects.toMatchObject({ code: 'unsupported_runtime' });
  });

  it('keeps the caller input ID when the same send is retried after reconnecting (the queue dedupes it)', async () => {
    await bridge.deliverSessionText(target, { text: 'one input', clientMessageId: 'input-request-1' });
    await bridge.deliverSessionText(target, { text: 'one input', clientMessageId: 'input-request-1' });
    expect(state.enqueued).toEqual([
      expect.objectContaining({ messageId: 'input-request-1', text: 'one input' }),
      expect.objectContaining({ messageId: 'input-request-1', text: 'one input' }),
    ]);
  });

  it.each(['starting', 'working', 'closed', 'lost'])('a %s session is queued the same way: no wake, no direct prompt, no legacy send', async (lifecycle) => {
    state.summaries = { s: summary(lifecycle) };
    bridge.setSessionWake(async () => { throw new Error('session-life starts ACP sessions'); });
    const text = 'Check this result.\nKeep the original wording.';
    expect(await bridge.deliverSessionText(target, { text: `  ${text}  ` })).toEqual({ accepted: 'queued' });
    expect(state.calls).toEqual([]);
    expect(state.enqueued).toEqual([expect.objectContaining({ sessionId: 'conv-1', text, kind: 'session-direct' })]);
  });
});

describe('确认 ACP 引擎活着（参数与审批入口）', () => {
  it('活着(含 starting)→ 直接投,❌ 不再唤醒一次', async () => {
    state.summaries = { s: summary('starting') };
    bridge.setSessionWake(async () => { state.calls.push('wake'); });
    await bridge.ensureAcpSessionLive(target.id);
    expect(state.calls).toEqual([]);
  });

  it('closed / 根本没有这条 → 先唤醒再投,顺序不能反', async () => {
    state.summaries = { s: summary('closed') };
    bridge.setSessionWake(async () => { state.calls.push('wake'); });
    await bridge.ensureAcpSessionLive(target.id);
    expect(state.calls).toEqual(['wake']);

    state.calls = [];
    state.summaries = { s: { ...summary('ready'), closing: true } };
    expect(await bridge.acpSessionLive('conv-1')).toBe(false);
    await bridge.ensureAcpSessionLive(target.id);
    expect(state.calls).toEqual(['wake']);

    // 编号 5:适配器自己退了(lost)也不活 —— 唤醒接回原会话再投,❌ 直接投进死掉的适配器。
    state.calls = [];
    state.summaries = { s: summary('lost') };
    expect(await bridge.acpSessionLive('conv-1')).toBe(false);
    await bridge.ensureAcpSessionLive(target.id);
    expect(state.calls).toEqual(['wake']);

    state.calls = [];
    state.summaries = {};
    await bridge.ensureAcpSessionLive(target.id);
    expect(state.calls).toEqual(['wake']);
  });

  it('阴控:不活又没接唤醒通道 → session_not_live,且**没有**投出去', async () => {
    state.summaries = {};
    await expect(bridge.ensureAcpSessionLive(target.id)).rejects.toMatchObject({
      name: 'SessionWriteError',
      code: 'session_not_live',
    });
    expect(state.calls).toEqual([]);
  });

  it('唤醒失败 → session_wake_failed 带原因,❌ 不吞成一串会话 id', async () => {
    state.summaries = {};
    bridge.setSessionWake(async () => { throw new Error('workspace is not mounted'); });
    await expect(bridge.ensureAcpSessionLive(target.id)).rejects.toMatchObject({
      code: 'session_wake_failed',
      message: expect.stringContaining('workspace is not mounted'),
    });
    expect(state.calls).toEqual([]);
  });
});

// #7035 终端提问:写取消键关掉选择器 → 等记录里有结果 → 回答当消息发出去。
it('ACP custody keeps the caption as sent until Life admits it', async () => {
  await bridge.deliverSessionText(target, { text: 'original caption', clientMessageId: 'queued-file' });
  await bridge.deliverSessionText(target, { text: 'following text', clientMessageId: 'queued-text' });
  expect(state.enqueued).toEqual([
    expect.objectContaining({ text: 'original caption', delivery: { queue: true, origin: 'manual' } }),
    expect.objectContaining({ text: 'following text' }),
  ]);
});

describe('session text admission fencing', () => {
  it('a terminal agent reads the words; the original input and the fence pass through', async () => {
    const fence = vi.fn(() => { state.calls.push('fence'); });
    state.sendStatus = 'queued';
    // Rows from before the explicit runtime field can still reach this bridge with null.
    const legacyTarget = { ...ptyTarget, runtime: null } as unknown as SessionWriteTarget;
    const result = await bridge.deliverSessionText(
      legacyTarget,
      { text: '  Caption stays.  ', clientMessageId: 'terminal-file' },
      fence,
    );
    expect(result).toEqual({ accepted: 'queued' });
    expect(state.calls).toEqual(['fence', 'send']);
    expect(state.sentParams).toEqual([{
      projectId: 'p', sessionId: 'conv-1', clientMessageId: 'terminal-file',
      text: 'Caption stays.',
      sourceInput: { text: 'Caption stays.' },
      kind: 'session-direct', beforeAdmission: fence,
    }]);
  });

  it.each([target, ptyTarget])('stops $runtime delivery if admission closes before handoff', async runtimeTarget => {
    const fence = vi.fn(() => { throw new Error('fixture admission closed'); });
    await expect(bridge.deliverSessionText(runtimeTarget, { text: 'Do not hand off' }, fence))
      .rejects.toThrow('fixture admission closed');
    expect(fence).toHaveBeenCalledOnce();
    expect(state.enqueued).toEqual([]);
    expect(state.sentParams).toEqual([]);
  });

  it('preserves uncertainty when a terminal delivery has no receipt', async () => {
    state.sendStatus = 'outcome-unknown';
    await expect(bridge.deliverSessionText(ptyTarget, { text: 'One input', clientMessageId: 'unknown' }))
      .rejects.toMatchObject({ code: 'session_not_live', admission: 'uncertain' });
    expect(state.calls).toEqual(['send']);
  });
});

it('retires insert cancellation attempts before forwarding a remote person Stop', async () => {
  const cancel = vi.fn(async (id: string, personStop?: true) => {
    state.calls.push(`cancel:${id}:${personStop}`);
    return { cancelled: true };
  });
  bridge.setSessionCancel(cancel);
  await expect(bridge.deliverSessionCancel(target)).resolves.toEqual({ cancelled: true });
  expect(state.calls).toEqual(['stop:conv-1', 'cancel:conv-1:true']);
});

it('forwards a stale turn id without stopping the next turn or its insert', async () => {
  const cancel = vi.fn(async () => ({ cancelled: false, alreadyEnded: true as const }));
  bridge.setSessionCancel(cancel);
  await expect(bridge.deliverSessionCancel(target, 'ended')).resolves.toEqual({ cancelled: false, alreadyEnded: true });
  expect(cancel).toHaveBeenCalledWith(target.id, true, 'ended');
  expect(state.calls).toEqual([]);
});
