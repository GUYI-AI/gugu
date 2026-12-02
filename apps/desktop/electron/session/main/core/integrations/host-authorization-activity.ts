import { integrationConnectionService } from '@main/core/integrations/integration-connection-service'

/** Refresh the account heartbeat at authorization boundaries, without waiting
 * for the periodic report. The connection service belongs to this bundle. */
export function onSessionpageAuthorizationActivityChange(listener: () => void): () => void {
  return integrationConnectionService.onAuthorizationActivityChange(listener)
}
