import { randomUUID } from 'node:crypto';
export { createSessionpageProjectionDeviceHost } from './projection-device-factory';
import { observeLiveWindowSources } from '../app-pages/live-window-source-changes';
import type { ProjectionRemoteSources } from '../app-pages/projection-remote-host';
import { nativeSessionScreenModule } from '../session-extension-services';

export const appProjectionSources: ProjectionRemoteSources = {
  list: async sessionId => (await import('./live-window-sources')).readLiveWindowSources(sessionId),
  observe: observeLiveWindowSources,
  connect: async (input, send) => (await import('./projection-remote-admit')).admitRemoteProjection(input, send),
  // Watched from a phone or another computer.
  page: async (session, send, state, presentation = false) => {
    // A page the window of this computer holds is drawn there (task-page-window.ts).
    const { watchTaskPageInWindow } = await import('./task-page-window');
    const inWindow = await watchTaskPageInWindow(randomUUID(), session, { send, state, presentation });
    if (inWindow) return inWindow;
    const [{ connectSessionAppPageScreen }, { sessionAppPageForScreen }] = await Promise.all([
      nativeSessionScreenModule(), import('./session-app-page-host')]);
    return connectSessionAppPageScreen(session, () => sessionAppPageForScreen(session), send, state, presentation);
  },
};
