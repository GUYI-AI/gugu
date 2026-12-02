import { buildSystemNoticeEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import type { Automation } from '@shared/core/automations/automation';
import { describeScheduleTime } from './schedule-time';

export type AgentScheduleChange =
  | { kind: 'cancelled'; automation: Automation }
  | { kind: 'paused'; automation: Automation }
  | { kind: 'rescheduled' | 'resumed'; automation: Automation; nextRunAt: number | null }
  /** #1928 人授权的 App 替它排了一条(只走 App 那条路;人自己在界面上是让它自己排)。 */
  | { kind: 'added'; automation: Automation; nextRunAt: number | null };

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
  const id = encodeTypedId('schedule', automation.id);
  if (change.kind === 'cancelled') {
    return `The person cancelled your schedule "${automation.name}" (${id}). It will not come back.`;
  }
  if (change.kind === 'paused') {
    return `The person paused your schedule "${automation.name}" (${id}). It will not come back unless they turn it on again.`;
  }
  const trigger = automation.triggerConfig;
  const tz = trigger?.tz ?? undefined;
  const next = change.nextRunAt != null ? describeScheduleTime(change.nextRunAt, tz) : null;
  if (change.kind === 'resumed') {
    return `The person turned your schedule "${automation.name}" (${id}) back on${next ? `; next ${next}` : ''}.`;
  }
  if (change.kind === 'added') {
    return `The person added the schedule "${automation.name}" (${id}) for you from an App${next ? `; next ${next}` : ''}. When it is due you get what it asks you to do.`;
  }
  const when =
    trigger?.at != null
      ? `to ${describeScheduleTime(trigger.at, tz)}`
      : `to repeat on cron "${trigger?.expr ?? ''}"${next ? `, next ${next}` : ''}`;
  return `The person moved your schedule "${automation.name}" (${id}) ${when}. What it asks you to do is unchanged.`;
}

/**
 * owner 10-19 B:人取消了、或改了 agent 排的那条的时间,告诉它 —— ❌ 叫醒它(起一个回合就要花额度),
 * 存着等它下一次干活时一起送进去。同一条再动一次,替换掉还没送出去的那一句(key 按这一条定时)。
 * 只在人那条路上调(controller):agent 自己 schedule_cancel 不必告诉它自己。
 */
export async function tellAgentScheduleChanged(
  change: AgentScheduleChange,
  deps: AgentScheduleNotifyDeps = defaultNotifyDeps
): Promise<void> {
  const sessionId = change.automation.agentSessionId;
  if (!sessionId) return;
  const text = agentScheduleChangeText(change);
  await deps.defer(
    sessionId,
    (messageId, said) =>
      buildSystemNoticeEnvelope({ messageId, content: said, at: formatDeliveryTimestamp(new Date().toISOString()) }),
    text,
    `automation:${change.automation.id}`
  );
}
