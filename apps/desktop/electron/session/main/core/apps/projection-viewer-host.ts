import { log } from '../session-extension-services';
import { AppProjectionViewers } from './app-projection-viewers';
import { openProjectionViewer } from './projection-viewer-provider';
import { appsService } from './apps-root';

export const appProjectionViewers = new AppProjectionViewers(appId => {
  const service = appsService(); service.get(appId);
  if (!service.isEnabled(appId) || !service.hasCapability(appId, 'agents:tools')) throw new Error('App projection access was revoked');
}, openProjectionViewer, error => log.warn('App projection viewer cleanup failed', { error: String(error) }));
