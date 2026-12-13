import { buildSystemNoticeEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import type { Automation } from '@shared/core/automations/automation';
import { describeScheduleTime } from './schedule-time';

// An authorized App can add a schedule on the person's behalf.
export type AgentScheduleChange = { automation: Automation } & (
  | { kind: 'cancelled' }
  | { kind: 'paused' }
  | { kind: 'rescheduled' | 'resumed' | 'added'; nextRunAt: number | null }
);

type AgentScheduleNotifyDeps = {
  /** 存下来、不叫醒,它下一次开始干活时一起送进去(`session_message` 的 defer 那一档)。 */
  defer(sessionId: string, envelope: (messageId: string, text: string) => string, text: string, keyScope: string): Promise<unknown>;
};

const defaultNotifyDeps: AgentScheduleNotifyDeps = {
  async defer(sessionId, envelope, text, keyScope) {
    // 动态取:与到点送回同一条投递(deliverToAgent),调度器的单测不为会话编排那一整套付代价。
    const { messageSessionFrom } = await import('@main/core/sessions/session-orchestration');
    return messageSessionFrom(envelope, sessionId, text, { keyScope, delivery: 'defer', key: 'changed' });
  },
};

/** 告诉 agent 的那一句(英文,与它收到的其它系统事实同一种口吻);带 schedule id,它要再改就用得上。 */
export function agentScheduleChangeText(change: AgentScheduleChange): string {
  const { automation } = change;
  const label = `"${automation.name}" (${encodeTypedId('schedule', automation.id)})`;
  if (change.kind === 'cancelled') {
    return `The person cancelled your schedule ${label}. It will not come back.`;
  }
  if (change.kind === 'paused') {
    return `The person paused your schedule ${label}. It will not come back unless they turn it on again.`;
  }
  const trigger = automation.triggerConfig;
  const tz = trigger?.tz ?? undefined;
  const next = change.nextRunAt != null ? describeScheduleTime(change.nextRunAt, tz) : null;
  if (change.kind === 'resumed') {
    return `The person turned your schedule ${label} back on${next ? `; next ${next}` : ''}.`;
  }
  if (change.kind === 'added') {
    return `The person added the schedule ${label} for you from an App${next ? `; next ${next}` : ''}. When it is due you get what it asks you to do.`;
  }
  const when =
    trigger?.at != null
      ? `to ${describeScheduleTime(trigger.at, tz)}`
      : `to repeat on cron "${trigger?.expr ?? ''}"${next ? `, next ${next}` : ''}`;
  return `The person moved your schedule ${label} ${when}. What it asks you to do is unchanged.`;
}

// Defer until the agent's next turn and replace any still-pending notice for the same schedule.
// Owner 10-19 B: notify the agent of a person's reschedule or cancellation on its next turn. ❌ Waking it now would spend a turn on the notice. Its own cancellation needs no notice.
export async function tellAgentScheduleChanged(
  change: AgentScheduleChange,
  deps: AgentScheduleNotifyDeps = defaultNotifyDeps
): Promise<void> {
  const { agentSessionId, id } = change.automation;
  if (!agentSessionId) return;
  await deps.defer(
    agentSessionId,
    (messageId, said) =>
      buildSystemNoticeEnvelope({ messageId, content: said, at: formatDeliveryTimestamp(new Date().toISOString()) }),
    agentScheduleChangeText(change),
    `automation:${id}`
  );
}
