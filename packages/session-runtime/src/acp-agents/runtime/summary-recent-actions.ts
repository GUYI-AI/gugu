import { recentActionName, type TranscriptItem } from '@gugu/session-core/acp';

export type RecentActionState = {
  entries: Array<{ id: string; name: string; atMs: number }>;
  seenToolIds: Set<string>;
  /** The newest tool action ever seen here, kept past the window: `lastActionAt` is that fact, not the window's edge. */
  lastAtMs: number | null;
};

export function collectToolNodes(nodes: readonly TranscriptItem[], out: Array<{ id: string; name: string }>): void {
  for (const node of nodes) {
    if (node.kind === 'message' || node.kind === 'thinking' || node.kind === 'compaction' || node.kind === 'context-reset' || node.kind === 'session-notice') continue
    if (node.kind === 'tool-group') {
      collectToolNodes(node.children, out)
      continue
    }
    const name = recentActionName(node)
    if (name) out.push({ id: node.id, name })
    if (node.children) collectToolNodes(node.children, out)
  }
}
