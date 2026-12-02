import type { LiveWindowResourceDescriptor } from '@shared/extensions/live-window-protocol';
import { extensionProjections } from './extension-projection-bridge';
import { extensionSessionAppPages, sessionAppPageForScreen } from './session-app-page-host';
import { extensionsService } from './extensions-root';
import { projectionSessionProject } from './projection-session';
import { liveWindowActivity } from './live-window-activity';

/** This read cannot acquire a page, start an App program or launch a native driver. */
export async function readLiveWindowSources(sessionId: string): Promise<LiveWindowResourceDescriptor[]> {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) throw new Error('A live window needs a session');
  await projectionSessionProject(sessionId);
  const result: LiveWindowResourceDescriptor[] = extensionProjections.describeSession(sessionId).map(source => {
    const manifest = extensionsService().get(source.extensionId).manifest;
    return { id: source.id, sessionId, type: 'app-projection', appId: source.extensionId, appVersion: manifest.version,
      title: manifest.name, size: source.size, activity: liveWindowActivity(sessionId, source.extensionId) };
  });
  const lease = extensionSessionAppPages.describeSession(sessionId)[0];
  if (lease) {
    const page = await sessionAppPageForScreen(sessionId);
    lease.signal.throwIfAborted();
    if (page && !page.isDestroyed()) result.unshift({ id: lease.id, sessionId, type: 'task-page', title: page.state().title, size: null,
      activity: liveWindowActivity(sessionId, 'browser-use') });
  }
  return result;
}
