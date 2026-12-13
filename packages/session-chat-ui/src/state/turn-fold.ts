/** Shared turn headers, labels and completion text. */
import { agentSendOf } from '@gugu/session-core/session-record/reply-process';
import { canBeReply } from '@gugu/session-core/session-record/turn-reply';
import { formatElapsed } from '@session-chat/lib/format-elapsed';
import { isGuguSilence } from '@gugu/core/local/agent/silenceMarker';
import type { ChatItem, StartPhase, TranscriptItem, TranscriptTurn, TurnProcessItem } from '@session-chat/model';
export { isEmptyAgentTurn } from './turn-visibility';

/** Returns true when the item is a user-role message (boundary seam sentinel). */
export function itemIsUser(item: ChatItem): boolean {
  return item.kind === 'message' && item.role === 'user';
}

/**
 * 能当这一轮回复的那一条:agent 自己说的话,或经 message_send / session_message 说出去的那段。规则只在 session-core
 * 一处(`turn-reply.ts` 的 `replyRoleOf`):人的话、hook 通知、`[NO_REPLY]`、空消息都不算。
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
export type TurnProcessHeader = { id: string; live: boolean; placeholder?: boolean; startedAt?: number; endedAt?: number };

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
  if (item.kind === 'message') return isGuguSilence(item.text) ? [] : [item.text.trim()];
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
  return { header: placeholderTurnHeader(turnProcessId(turn.id)), at: turn.items.length };
}

/** The one wording of a start phase: 「启动中 · 启动引擎」, or the phase alone when no step is known. */
export function startPhaseLabel(starting: StartPhase, translate: (key: string, vars?: Record<string, string>) => string): string {
  const [phase, word] = starting.split(':');
  return word ? translate('transcript.startingStep', { phase: translate(`transcript.${phase}`), step: translate(`transcript.startWord.${word}`) })
    : translate(`transcript.${phase}`);
}

type ProcessHead = { live?: boolean; placeholder?: boolean; starting?: TurnProcessItem['starting']; startedAt?: number; endedAt?: number };

/**
 * The words of a live head that is not working yet, the same in every layout: its session still starting, or a
 * placeholder (no process to fold yet — the input may not even have reached its machine).
 */
export function liveHeadWithoutWork(process: ProcessHead, translate: (key: string, vars?: Record<string, string>) => string): string | null {
  if (!process.live) return null;
  // 占位(还没有可折的过程)与「在跑、但这一段不知道从哪开始」是两件事,两句话(#124 review)。
  if (process.starting) return startPhaseLabel(process.starting, translate);
  return process.placeholder ? translate('transcript.turnPlaceholder') : null;
}

/** A placeholder has nothing to time: seconds appear with the work (owner 2026-10-23), whatever the layout. */
export function untimedHead(process: ProcessHead): boolean {
  return !!process.live && !!process.placeholder && !process.starting;
}

export function turnProcessLabel(
  process: ProcessHead,
  now: number,
  translate: (key: string, vars?: Record<string, string>) => string
): string {
  const { live, startedAt, endedAt } = process;
  if (live) {
    const waiting = liveHeadWithoutWork(process, translate);
    if (waiting) return waiting;
    if (startedAt === undefined) return translate('transcript.working');
    return translate('transcript.turnElapsed', { elapsed: formatElapsed(Math.max(0, now - startedAt)) });
  }
  if (startedAt !== undefined && endedAt !== undefined) {
    return translate('transcript.turnTook', { elapsed: formatElapsed(Math.max(0, endedAt - startedAt)) });
  }
  return translate('transcript.turnProcess');
}
