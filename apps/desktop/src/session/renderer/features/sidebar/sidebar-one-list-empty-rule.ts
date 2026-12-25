import { isRetiredAssistantSession } from '@gugu/core/shared/retiredAssistant';
import type { Device } from '@gugu/core/shared/types/chat';
import { deviceSessionsOf, type DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory';

// GUYI-AI/gugu#2548 the one list's empty state: while the list has no tasks yet it says what will appear there, and when
// this computer also has sessions from other tools that were never imported, it offers to import them (it opens the
// import part of 会话历史). A fact not known yet = not shown: a note that shows and then goes is worse than one that
// comes a moment later.

/**
 * Does the list have no tasks yet: no session on any of my machines, the retired assistant's own aside. Read from the same
 * cross-machine session directory the list places my agents from (lib/sidebarOneList, agentTaskHomes). A session with no
 * agent on it is still a task. A list not read is not an empty one: this computer answers for itself, another one with its
 * list or the one it last reported. null = not known yet; false also when a list cannot be read.
 */
export function listHasNoSessions(
  devices: readonly Device[],
  directory: Readonly<Record<string, DeviceSessions>>,
  thisDeviceId: string | null,
  assistantId: string | null | undefined,
): boolean | null {
  if (devices.length === 0) return null;
  const lists = devices.map((device) => {
    const live = directory[device.device_id];
    const here = device.device_id === thisDeviceId;
    const read = live?.cached === false || (!here && device.session_digest !== undefined);
    return { read, failed: !read && !!live?.error, sessions: (here && live ? live : deviceSessionsOf(device, directory)).sessions };
  });
  const sessions = lists.flatMap((list) => list.sessions);
  if (sessions.length > 0 && assistantId === undefined) return null;
  if (sessions.some((session) => !isRetiredAssistantSession(session, assistantId)) || lists.some((list) => list.failed)) return false;
  return lists.every((list) => list.read) ? true : null;
}

/**
 * The offer shows when the list has no tasks and this computer has sessions in 会话历史's import part.
 * `importable` = how many sections that part lists on this computer (null = not read yet).
 */
export function importOfferShown(noSessions: boolean | null, importable: number | null): boolean {
  return noSessions === true && importable !== null && importable > 0;
}

