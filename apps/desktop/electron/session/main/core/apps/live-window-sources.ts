import type { LiveWindowResourceDescriptor } from '@shared/extensions/live-window-protocol';
import { appProjections } from './app-projection-bridge';
import { sessionTaskPage } from './session-app-page-host';
import { taskPageTitle } from './task-page-window';
import { appsService } from './apps-root';
import { projectionSessionProject } from './projection-session';
import { liveWindowActivity } from './live-window-activity';

/** This read cannot acquire a page, start an App program or launch a native driver. */
export async function readLiveWindowSources(sessionId: string, inWindow = true): Promise<LiveWindowResourceDescriptor[]> {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) throw new Error('A live window needs a session');
  await projectionSessionProject(sessionId);
  const result: LiveWindowResourceDescriptor[] = appProjections.describeSession(sessionId).map(source => {
    const manifest = appsService().get(source.extensionId).manifest;
    return { id: source.id, sessionId, type: 'app-projection', appId: source.extensionId, appVersion: manifest.version,
      title: manifest.name, size: source.size, activity: liveWindowActivity(sessionId, source.extensionId) };
  });
  const lease = sessionTaskPage(sessionId);
  if (lease) {
    const title = await taskPageTitle(sessionId, inWindow);
    lease.signal.throwIfAborted();
    if (title !== null) result.unshift({ id: lease.id, sessionId, type: 'task-page', title, size: null,
      activity: liveWindowActivity(sessionId, 'browser-use') });
  }
  return result;
}
