import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { turnProcessLabel } from '@session-chat/state/turn-fold';
import { backgroundTasksLabel } from '../background-tasks/background-tasks-parts';
import { readableLabel, rowTranslator } from '../readable-label';

type Process = NonNullable<ChatMessage['conversationProcess']>;

export function processSummary(process: Process, translate: ReturnType<typeof rowTranslator>, now: number, agent?: string | null) {
  // An undated historical reply keeps the disclosure icon and any known steps.
  const label = process.live || (Number.isFinite(process.startedAt) && Number.isFinite(process.endedAt))
    ? turnProcessLabel(process, now, translate, agent) : null;
  const steps = process.steps ? translate(process.steps === 1 ? 'transcript.processStepsOne' : 'transcript.processSteps', { count: process.steps }) : null;
  return [label, steps].filter(Boolean).join(translate('metadata.separator'));
}

export function processButtonLayout(process: Process, ctx: MeasureCtx) {
  // Reserve a stable live width. Ticks change only the text, never the row geometry.
  const sample = (process.startedAt ?? 0) + (process.idleMs ?? 0) + 999 * 3600000 + 59 * 60000;
  const summary = processSummary(process, rowTranslator(ctx), sample, ctx.commands?.conversationAgentName?.());
  const label = readableLabel(summary, ctx, ctx.width - 40, 12, 22, 400, true);
  return { width: Math.min(ctx.width, label.width + 40), height: Math.max(22, label.height) };
}

export function backgroundPillLayout(ownerId: string, ctx: MeasureCtx) {
  const bg = ctx.background;
  if (!bg || bg.ownerId !== ownerId) return null;
  const label = readableLabel(backgroundTasksLabel(rowTranslator(ctx), bg.commands.length, bg.subagents.length), ctx, ctx.width - 36, 12, 22, 400, true);
  return { ...label, width: Math.min(ctx.width - 19, label.width + 17) };
}

export function processRowHeight(ownerId: string, process: Process, ctx: MeasureCtx) {
  const button = processButtonLayout(process, ctx);
  const bg = backgroundPillLayout(ownerId, ctx);
  return !bg ? button.height : button.width + bg.width + 19 <= ctx.width
    ? Math.max(button.height, bg.height) : button.height + bg.height;
}
