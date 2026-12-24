export { createSessionpageProjectionDeviceHost } from './projection-device-factory';
import { observeLiveWindowSources } from '../app-pages/live-window-source-changes';
import type { ProjectionRemoteSources } from '../app-pages/projection-remote-host';
import { nativeSessionScreenModule } from '../session-extension-services';

export const appProjectionSources: ProjectionRemoteSources = {
  // Watched from a phone or another computer: not this computer's window.
  list: async sessionId => (await import('./live-window-sources')).readLiveWindowSources(sessionId, false),
  observe: observeLiveWindowSources,
  connect: async (input, send) => (await import('./projection-remote-admit')).admitRemoteProjection(input, send),
  page: async (session, send, state, presentation) => {
    const [{ connectSessionAppPageScreen }, { sessionAppPageForScreen }] = await Promise.all([
      nativeSessionScreenModule(), import('./session-app-page-host')]);
    return connectSessionAppPageScreen(session, () => sessionAppPageForScreen(session), send, state, presentation);
  },
};
