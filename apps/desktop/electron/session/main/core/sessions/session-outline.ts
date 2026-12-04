import type { SessionOutlinePage, SessionOutlineRequest } from '@shared/core/sessions/session-outline';
import { displayOutline } from '../session-timeline/display-reader';

/** The turns older than the viewer's loaded page, from the directory's lightweight rail rows. */
export async function getOutlinePage(params: SessionOutlineRequest & { sessionId: string }): Promise<SessionOutlinePage> {
  const { withTimeline } = await import('../session-timeline/timeline-entries');
  const result = await withTimeline(params.sessionId, timeline => displayOutline(timeline, params));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
