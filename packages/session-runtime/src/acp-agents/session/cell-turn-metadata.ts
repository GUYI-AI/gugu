import type { QueuedPrompt, StopReason, TranscriptTurnOutcome, TranscriptTurnTrigger } from '@gugu/session-core/acp';

export function machineOutcome(
  outcome: TranscriptTurnOutcome
): { kind: 'stopped'; stopReason: StopReason } | { kind: 'errored' } {
  if (outcome.kind === 'error') return { kind: 'errored' };
  if (outcome.kind === 'cancelled') return { kind: 'stopped', stopReason: 'cancelled' };
  return { kind: 'stopped', stopReason: toStopReason(outcome.reason) };
}

export function outcomeFromStopReason(stopReason: StopReason): TranscriptTurnOutcome {
  if (stopReason === 'cancelled') return { kind: 'cancelled', reason: stopReason };
  return { kind: 'done', reason: stopReason };
}

/** What a failed turn says where only words go (its sender, the session row, the source chat): the failing side's, else ours. */
export function failedTurnText(outcome: Extract<TranscriptTurnOutcome, { kind: 'error' }>): string | null {
  const ours = outcome.reason === 'empty_reply' ? 'The model returned nothing. Please try again later.' : outcome.reason;
  return outcome.detail ?? outcome.said ?? outcome.guguSaid ?? ours ?? null;
}

function toStopReason(reason: TranscriptTurnOutcome['reason']): StopReason {
  switch (reason) {
    case 'interrupted_for_message':
      return 'cancelled';
    case 'cancelled':
    case 'end_turn':
    case 'max_tokens':
    case 'max_turn_requests':
    case 'refusal':
      return reason;
    default:
      return 'end_turn';
  }
}

/**
 * 这个子智能体能不能比派它的那一轮活得久:后台的,和有自己会话的(结局由它自己的 `subagent_update` /
 * `subagent_state_update` 报 —— ACP v2 的父回合在自己的结果处就结束,子智能体照跑)。
 * 一轮结束不替它们收尾,它们在跑时会话是 park。
 */
export function outlivesTurn(agent: { background?: boolean; subagentSessionId?: string }): boolean {
  return agent.background === true || agent.subagentSessionId !== undefined;
}

/**
 * 「主人亲手发的」只有一种:会话页输入框打的(`manual`)。插不插队、这一轮算不算主人开的、`trigger` 记不记 owner
 * 三处都只认这一个判断。`typed` / 缺省是别处原样送进来的正文(开场委派、会话直发),不是主人打的字。
 */
export function isOwnerOrigin(origin: QueuedPrompt['origin']): boolean {
  return origin === 'manual';
}

/**
 * 一句 prompt 开的一轮是被什么起的(`TranscriptTurn.trigger`)。主人亲手发的(`isOwnerOrigin`)= owner;
 * 投递按信封认:`route="scheduled"` = 到点的定时任务,其余 = delivery,带上信封里的 `chat=`(几条并成一轮时是多个)。
 * `typed` / 缺省(不带信封、原样送进来的正文)也算 delivery,没有 chatIds。
 * 只读信封头这一层属性,❌ 解析正文;信封的唯一属主在 core,这里不另造第二份格式。
 */
export function promptTrigger(prompt: { origin?: QueuedPrompt['origin']; text: string }): TranscriptTurnTrigger {
  if (isOwnerOrigin(prompt.origin)) return { kind: 'owner' };
  if (prompt.origin !== 'communication') return { kind: 'delivery' };
  const heads = prompt.text.match(/<gugu_delivery\s[^>]*>/g) ?? [];
  if (heads.length > 0 && heads.every((head) => /\sroute="scheduled"/.test(head))) return { kind: 'schedule' };
  const chatIds = [...new Set(heads.flatMap((head) => {
    const chat = /\schat="([^"]+)"/.exec(head)?.[1];
    return chat ? [chat] : [];
  }))];
  return { kind: 'delivery', ...(chatIds.length ? { chatIds } : {}) };
}
