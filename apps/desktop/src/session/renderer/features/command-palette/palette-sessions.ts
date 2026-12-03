import type { SearchItem } from '@shared/core/search';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { isRetiredAssistantSession } from '@gugu/core/shared/retiredAssistant';
import { rowOpens } from '@/session/renderer/lib/remote-sessions/session-directory';
import { rankPaletteMatches } from './palette-rank';

type ListedSession = { deviceId: string; summary: SessionpageSessionSummary; live: boolean };

type PaletteSession = SearchItem & { deviceId?: string; deviceLabel?: string };
type ListedPaletteSession = ListedSession & { deviceLabel: string };

/** The existing local recall and device directory share one recent/title list. */
export function paletteSessions(local: readonly SearchItem[], listed: readonly ListedPaletteSession[], query: string, assistantId: string | null, recent: readonly string[] = []): PaletteSession[] {
  const sessions = new Map<string, PaletteSession>(local.filter(item => item.kind === 'session').map(item => [item.id, item]));
  const remote = listed
    .filter(({ summary }) => rowOpens(summary) && !isRetiredAssistantSession(summary, assistantId))
    .map(({ deviceId, deviceLabel, summary }): PaletteSession => ({
      kind: 'session', id: summary.conversationId, projectId: summary.projectId,
      title: summary.title,
      subtitle: '', score: 0, lastInteractedAt: summary.lastInteractedAt, deviceId, deviceLabel,
    }));
  for (const item of rankPaletteMatches(remote, query, item => [item.title])) {
    if (!sessions.has(item.id)) sessions.set(item.id, item);
  }
  const merged = [...sessions.values()];
  if (query.trim()) return rankPaletteMatches(merged, query, item => [item.title], { recallOnly: true });
  const at = (item: SearchItem) => item.lastInteractedAt ? new Date(item.lastInteractedAt).getTime() : Number.NEGATIVE_INFINITY;
  const rank = (item: SearchItem) => recent.includes(item.id) ? recent.indexOf(item.id) : recent.length;
  return merged.sort((a, b) => rank(a) - rank(b) || at(b) - at(a)).slice(0, 10);
}
