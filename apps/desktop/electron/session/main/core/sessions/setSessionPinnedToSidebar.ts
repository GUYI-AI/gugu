import { writeSessionPin } from './session-pin-write';

/**
 * #2548 固定到左侧栏 — the one write path, same shape as setSessionPinned: the renderer moves the row on the change
 * event. A pinned child keeps its own row as well as its place under its parent.
 */
export function setSessionPinnedToSidebar(sessionId: string, isPinnedToSidebar: boolean): Promise<void> {
  return writeSessionPin(sessionId, { isPinnedToSidebar });
}
