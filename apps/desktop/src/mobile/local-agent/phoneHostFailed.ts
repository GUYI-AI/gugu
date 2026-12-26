import type { PhoneAgentHostState } from './nativeAgent'

/** Meant to run agents and will not get ready: it could not be reached or started, or it stopped part-way. */
export function phoneHostFailed(host: { status: PhoneAgentHostState['status'] } | null, unreachable: boolean): boolean {
  return unreachable || host?.status === 'failed' || host?.status === 'interrupted' || host?.status === 'stopped'
}
