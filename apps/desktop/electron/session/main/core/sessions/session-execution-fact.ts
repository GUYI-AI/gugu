import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import type { SessionSummary } from '@gugu/session-core/acp';
import { sessionModelFromDecision, type SessionModel } from './session-model-fact';

const MAX_AGE = 5 * 60_000;

function isActive(harness: string | null, live: SessionSummary | undefined): live is SessionSummary {
  return live !== undefined && live.providerId === harness && !live.closing
    && (live.lifecycle === 'working' || live.lifecycle === 'ready' || live.lifecycle === 'cancelling');
}

function observedModel(stored: SessionModel, live: SessionSummary | undefined): SessionModel {
  if (!live?.modelId || !live.modelSource || customModelRefFromOption(stored.spawn_model_id)) return stored;
  return sessionModelFromDecision(undefined, null, { modelId: live.modelId, source: live.modelSource });
}

function nativeLimit(harness: string | null, live: SessionSummary | undefined, model: SessionModel, custom: boolean) {
  return harness === 'claude' && live?.modelSource === 'harness' && model.source === 'harness' && !custom
    ? live.rateLimit : undefined;
}

function usableWindow(limit: SessionSummary['rateLimit'], now: number) {
  if (!limit?.window || limit.utilization == null || limit.utilization < 0 || limit.utilization > 1) return;
  if (limit.resetsAt == null || limit.resetsAt <= now) return;
  return { window: limit.window, used_percent: limit.utilization * 100, resets_at: limit.resetsAt };
}

function validReadAt(readAt: number | undefined, now: number): readAt is number {
  return readAt != null && readAt <= now && now - readAt <= MAX_AGE;
}

export function executionFromCache(harness: string | null, stored: SessionModel, runtime: SessionSummary | undefined, now: number) {
  const live = isActive(harness, runtime) ? runtime : undefined;
  const model = observedModel(stored, live);
  const custom = model.source === 'harness' && !!customModelRefFromOption(model.spawn_model_id);
  const limit = nativeLimit(harness, live, model, custom);
  const window = usableWindow(limit, now);
  const readAt = live?.rateLimitReadAt;
  const billing_source = model.source === 'gugu' ? 'gugu-credits' : custom ? 'custom-endpoint' : 'unknown';
  const identity = { harness, model_id: model.id, billing_source };
  if (window && validReadAt(readAt, now)) {
    return { ...identity, quota: { kind: 'subscription', read_at: readAt, windows: [window] } };
  }
  return { ...identity, quota: { kind: 'unknown', reason: limit ? 'no-current-window'
    : billing_source === 'gugu-credits' ? 'billing-source-does-not-report-quota' : 'bound-quota-cache-unavailable' } };
}
