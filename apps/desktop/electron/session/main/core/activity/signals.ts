import { activityCaptureAllowed } from './capture';
import { subscribeSet } from '@gugu/core/shared/subscribeSet';
import type { ActivityObservation } from '../../../../foundation/activity-contract';

/** A producer's report: typed metadata only, never a project (the journal derives it from the subject). */
type ActivitySignal = Omit<ActivityObservation, 'observed_at'>;
const listeners = new Set<(event: ActivitySignal) => void>();
/** Producers send only typed metadata, after their original fact is committed. */
export function activitySignal(event: ActivitySignal): void {
  if (activityCaptureAllowed()) for (const listener of listeners) listener(event);
}
export function onActivitySignal(listener: (event: ActivitySignal) => void): () => void {
  return subscribeSet(listeners, listener);
}
