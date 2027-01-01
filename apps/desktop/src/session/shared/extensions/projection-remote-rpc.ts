import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED, projectionInputOutcome, type ProjectionInputOutcome } from './projection-protocol';
import { browserWatchRefusal } from '../browser-page-feedback';

/** The same authenticated task-page watch on desktop, phone, cloud and SSH. */
export const PROJECTION_REMOTE_RPC = {
  sources: 'appProjection.sources', observeSources: 'appProjection.observeSources', unobserveSources: 'appProjection.unobserveSources',
  watch: 'appProjection.watch', send: 'appProjection.send', unwatch: 'appProjection.unwatch', control: 'appProjection.pageControl',
} as const;
export const PROJECTION_REMOTE_PACKET = 'appProjection.packet';
export const PROJECTION_REMOTE_PAGE_STATE = 'appProjection.pageState';

/** A watched computer from before pictures were video refuses the watch that asks for it (`invalid_payload`). */
export const remoteWatchRefusal = <T extends { code?: string }>(error: T, locale: string): T | Error =>
  error.code === 'invalid_payload' ? Object.assign(new Error(browserWatchRefusal(locale, 'updateThatComputer')), { code: 'update-needed' }) : error;

/**
 * The watched computer's answer to one input (`send`), as the viewer page's outcome. A failure carries whether the input
 * may still have landed and, when its source decided, that source's own outcome; its text comes back beside the outcome
 * for the viewer's log, because the outcome's reason is what the person reads.
 */
export function remoteProjectionInputOutcome(result: Record<string, unknown>): { outcome: ProjectionInputOutcome; failure?: string } {
  if (result.status === 'applied') return { outcome: { status: 'applied' } };
  const failure = typeof result.message === 'string' ? result.message.slice(0, 1000) : 'Projection input failed';
  if (result.outcome !== undefined) return { outcome: projectionInputOutcome(result.outcome), failure };
  return { outcome: result.uncertain === true ? { status: 'unknown', reason: PROJECTION_UNCONFIRMED } : { status: 'rejected', reason: PROJECTION_NOT_SENT }, failure };
}
