import { BrowserWindow } from 'electron';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { log } from '@main/lib/logger';
import type { ResourceContext } from '@shared/resource-monitor';

export function windowFacts(): ResourceContext['windows'] {
  return BrowserWindow.getAllWindows().map((w) => ({ id: w.id, title: w.getTitle(), focused: w.isFocused(), visible: w.isVisible(), minimized: w.isMinimized() }));
}

/** Uses existing main-process facts without waking a renderer or installing a timer. */
export async function collectResourceContext(windows = windowFacts()): Promise<ResourceContext> {
  const context: ResourceContext = { windows };
  try {
    const sessions = await agentStatusWriter.snapshot();
    context.localSessions = { total: sessions.length, running: 0, waiting: 0, scheduled: 0, unknown: 0 };
    for (const { reading } of sessions) {
      if (!reading) context.localSessions.unknown++;
      else if (reading.status === 'needs_user') context.localSessions.waiting++;
      else if (reading.running || reading.background === 'running') context.localSessions.running++;
      else if (reading.background === 'scheduled') context.localSessions.scheduled++;
    }
  } catch (error) {
    log.warn('resource monitor runtime context unavailable', error);
    context.unavailable = 'Local runtime state unavailable';
  }
  return context;
}
