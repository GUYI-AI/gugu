import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { turnProcessLabel } from '@session-chat/state/turn-fold';
import { backgroundTasksLabel } from '../background-tasks/background-tasks-parts';
import { readableLabel, rowTranslator } from '../readable-label';

type Process = NonNullable<ChatMessage['conversationProcess']>;

export function processSummary(process: Process, translate: ReturnType<typeof rowTranslator>, now: number, agent?: string | null, compact = false) {
  // An undated historical reply keeps the disclosure icon and any known steps.
  const label = process.live || (Number.isFinite(process.startedAt) && Number.isFinite(process.endedAt))
    ? turnProcessLabel(process, now, translate, agent, compact) : null;
  const steps = process.steps ? translate(process.steps === 1 ? 'transcript.processStepsOne' : 'transcript.processSteps', { count: process.steps }) : null;
  return [label, steps].filter(Boolean).join(compact ? ' · ' : translate('metadata.separator'));
}

export function processButtonLayout(process: Process, ctx: MeasureCtx) {
  // Reserve a stable live width. Ticks change only the text, never the row geometry.
  const sample = (process.startedAt ?? 0) + (process.idleMs ?? 0) + 999 * 3600000 + 59 * 60000;
  const compact = !ctx.theme.layout.phone;
  const chrome = compact ? 22 : 40;
  const summary = processSummary(process, rowTranslator(ctx), sample, ctx.commands?.conversationAgentName?.(), compact);
  const label = readableLabel(summary, ctx, ctx.width - chrome, 12, 22, 400, true);
  return { width: Math.min(ctx.width, label.width + chrome), height: Math.max(22, label.height) };
}

/** How wide the pill is when all its words show. It stays on the process line: short of room, its words end in an ellipsis. */
export function backgroundPillWidth(ownerId: string, ctx: MeasureCtx) {
  const bg = ctx.background;
  if (!bg || bg.ownerId !== ownerId) return 0;
  const words = backgroundTasksLabel(rowTranslator(ctx), bg.commands.length, bg.subagents.length);
  return readableLabel(words, ctx, Number.MAX_SAFE_INTEGER, 12, 22, 400, true).width + (ctx.theme.layout.phone ? 17 : 0);
}
