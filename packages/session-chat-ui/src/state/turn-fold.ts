/** Shared turn headers, labels and completion text. */
import { ranFrom } from '@gugu/session-core/session-record/runtime-turn';
import { agentSendOf } from '@gugu/session-core/session-record/reply-process';
import { canBeReply } from '@gugu/session-core/session-record/turn-reply';
import { formatElapsed } from '@session-chat/lib/format-elapsed';
import type { ChatItem, StartPhase, TranscriptItem, TranscriptTurn, TurnProcessItem } from '@session-chat/model';
export { isEmptyAgentTurn } from './turn-visibility';

/** Returns true when the item is a user-role message (boundary seam sentinel). */
export function itemIsUser(item: ChatItem): boolean {
  return item.kind === 'message' && item.role === 'user';
}

/**
 * 能当这一轮回复的那一条:agent 自己说的话,或经 message_send / session_message 说出去的那段。规则只在 session-core
 * 一处(`turn-reply.ts` 的 `replyRoleOf`):人的话、hook 通知、空消息都不算。
 */
const isAssistantMessage = (item: ChatItem): boolean => canBeReply(item as TranscriptItem);

/** 这一条里 agent 说的话:它自己的回复,或经 message_send / session_message 说出去的那段(`agentSendOf`)。 */
function replyText(item: ChatItem): string {
  return item.kind === 'message' ? item.text : (agentSendOf(item as TranscriptItem)?.text ?? '');
}

/**
 * 第 `segment` 段折叠头的 id。第 0 段沿用原来的 `${turnId}:process` —— 绝大多数轮只有
 * 一段,换了 id 等于把所有人已经点开过的那些头的状态全丢掉。
 */
export function turnProcessId(turnId: string, segment = 0): string {
  return segment === 0 ? `${turnId}:process` : `${turnId}:process#${segment}`;
}

/** 一段过程的时间头:和桌面 `turn-process` 行同一组事实。 */
export type TurnProcessHeader = Pick<TurnProcessItem, 'id' | 'placeholder' | 'sending' | 'startedAt' | 'endedAt'> & { live: boolean };

/** Real results for the completion action bar when this run has no reply text. */
export function completedTurnResult(turn: TranscriptTurn, active: boolean): string | null {
  if (turn.initiator !== 'user' || active || turn.outcome?.kind !== 'done') return null;
  const items = turn.items as readonly ChatItem[];
  let lastReply = -1;
  let lastCall = -1;
  items.forEach((item, index) => {
    const reply = isAssistantMessage(item);
    if (reply && replyText(item).trim().length > 0) lastReply = index;
    else if (item.kind === 'tool' || ('toolCallId' in item && item.kind !== 'subagent-done-tool-call')) lastCall = index;
  });
  if (lastReply >= 0 && lastReply > lastCall) return null;
  const text = items.flatMap(completionItemText).filter(Boolean).join('\n\n');
  return text || null;
}

function completionItemText(item: ChatItem): string[] {
  if (itemIsUser(item)) return [];
  if (item.kind === 'message') return [item.text.trim()];
  if (item.kind === 'thinking') return [item.text];
  const title = 'title' in item ? item.title : 'name' in item ? item.name : '';
  const input = 'rawInput' in item && item.rawInput != null ? JSON.stringify(item.rawInput, null, 2) : '';
  const output = 'outputText' in item ? item.outputText : 'result' in item ? item.result : '';
  return [[title, input, output].filter((value): value is string => typeof value === 'string' && value.length > 0).join('\n')];
}

/** 头开着没有。开关记的是「点过没有」;跑着默认摊开,所以活动层把它反过来读。 */
export function turnProcessExpanded(live: boolean | undefined, toggled: boolean): boolean {
  return live ? !toggled : toggled;
}

/** 等第一条非用户记录时的占位头。 */
export function placeholderTurnHeader(id: string): TurnProcessHeader {
  return { id, live: true, placeholder: true };
}

/** 非对话首帧只在等待第一条非用户记录时保留占位。 */
export function pendingTurnHeader(turn: TranscriptTurn, active: boolean): { header: TurnProcessHeader; at: number } | null {
  if (!active || !(turn.items as readonly ChatItem[]).every(itemIsUser)) return null;
  const header = placeholderTurnHeader(turnProcessId(turn.id));
  if (turn.sending) header.sending = true;
  else header.startedAt = ranFrom(turn);
  return { header, at: turn.items.length };
}

/** The step already describes startup. Keep the separate restoring phase when resuming a session. */
function startPhaseLabel(starting: StartPhase, translate: (key: string, vars?: Record<string, string>) => string): string {
  const [phase, word] = starting.split(':');
  if (!word) return translate(`transcript.${phase}`);
  const step = translate(`transcript.startWord.${word}`);
  return phase === 'restoring' ? translate('transcript.startingStep', { phase: translate('transcript.restoring'), step }) : step;
}

type ProcessHead = Pick<TurnProcessItem, 'live' | 'sending' | 'starting' | 'placeholder' | 'startedAt' | 'endedAt' | 'idleMs' | 'retrySince' | 'outcome'>;

export function tickingHead(process: ProcessHead): boolean {
  return !!process.live && !process.sending && Number.isFinite(process.startedAt);
}

/** Same words for the conversation, classic view, measurement and accessible name. */
export function turnProcessLabel(
  process: ProcessHead,
  now: number,
  translate: (key: string, vars?: Record<string, string>) => string,
  agent?: string | null,
  compact = false,
): string {
  const { live, startedAt, endedAt } = process;
  if (process.sending) {
    const phase = agent ? translate('transcript.sendingToAgent', { agent }) : translate('transcript.sendingPrompt');
    return process.starting ? translate('transcript.startingStep', { phase, step: startPhaseLabel(process.starting, translate) }) : `${phase}…`;
  }
  if (live && process.retrySince !== undefined) {
    return translate('transcript.turnRetrying', { elapsed: formatElapsed(now - process.retrySince) });
  }
  const end = live ? now : endedAt;
  if (startedAt === undefined || end === undefined || !Number.isFinite(startedAt) || !Number.isFinite(end)) {
    if (!live) return translate('transcript.turnProcess');
    return translate(process.placeholder ? 'transcript.turnPlaceholder' : 'transcript.working');
  }
  const elapsed = formatElapsed(end - startedAt - (process.idleMs ?? 0));
  const key = processTimeKey(process, compact);
  return key ? translate(key, { elapsed }) : elapsed;
}

function processTimeKey({ live, outcome }: ProcessHead, compact: boolean) {
  if (!live && outcome === 'cancelled') return 'transcript.turnInterruptedAfter';
  if (!live && outcome === 'error') return 'transcript.turnFailedAfter';
  if (compact) return null;
  return live ? 'transcript.turnElapsed' : 'transcript.turnTook';
}
