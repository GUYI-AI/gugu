import type { AgentProviderId } from '@gugu/session-plugins/agents';
import {
  getPageSessions,
  getTerminalsForSession,
} from '@renderer/features/sessions/stores/session-selectors';
import { appState } from '@renderer/lib/stores/app-state';
import { formatBytes } from '@renderer/utils/formatBytes';
import { createLifecycleScriptTerminalId } from '@shared/core/terminals/terminals';
import { resourceTotals } from '@shared/resource-monitor';
import type {
  ResourceAppProcess,
  ResourcePtyEntry,
  ResourceSnapshot,
} from '@shared/resource-monitor';

export type Entry = ResourcePtyEntry & {
  sessionName?: string;
  providerId?: AgentProviderId;
  displayTitle?: string;
};

export type SessionBucket = {
  scopeId: string;
  sessionName: string;
  entries: Entry[];
  cpuSum: number;
};

export type Group = {
  projectId: string;
  projectName: string;
  sessions: SessionBucket[];
  entryCount: number;
};

const UNKNOWN_PROJECT_ID = '__unknown__';

/**
 * Lifecycle-script PTYs are labelled by their terminal id (see
 * `createLifecycleScriptTerminalId`), which has no provider/conversation
 * metadata. Map those ids to friendly labels so they don't render as the
 * truncated "script-l…" leaf id.
 */
const LIFECYCLE_SCRIPT_LABELS: Record<string, string> = {
  [createLifecycleScriptTerminalId('setup')]: 'Setup script',
  [createLifecycleScriptTerminalId('run')]: 'Run script',
  [createLifecycleScriptTerminalId('teardown')]: 'Teardown script',
};

export function isLifecycleScriptEntry(entry: Pick<Entry, 'leafId'>): boolean {
  return entry.leafId in LIFECYCLE_SCRIPT_LABELS;
}

/** Single source of truth for an entry's display label. */
export function entryLabel(entry: Entry, agentNames?: Map<string, string>): string {
  return (
    LIFECYCLE_SCRIPT_LABELS[entry.leafId] ||
    entry.displayTitle ||
    (entry.providerId ? agentNames?.get(entry.providerId) : undefined) ||
    entry.providerId ||
    entry.leafId.slice(0, 8)
  );
}

export function formatReport(snapshot: ResourceSnapshot, groups: Group[]): string {
  const totals = resourceTotals(snapshot);
  const percent = (cpu: number | undefined) => (cpu === undefined ? '–' : `${cpu.toFixed(1)}%`);
  const lines: string[] = [];
  lines.push(`CPU (100% = one core) ${percent(totals.cpuPercent)} Memory (${snapshot.memoryMetric === 'footprint' ? 'footprint' : 'RSS'}) ${totals.memoryBytes === undefined ? '–' : formatBytes(totals.memoryBytes)}`);
  const page = snapshot.recent;
  if (page) lines.push(`Last minute: long frames ${page.longFrames}, slow interactions ${page.slowInteractions}, style+layout ${page.styleLayoutMs === undefined ? '–' : `${Math.round(page.styleLayoutMs)} ms`}`);
  for (const group of snapshot.processGroups ?? []) {
    lines.push(`${group.label} ${percent(group.cpu)} ${formatBytes(group.memory)}${group.sessionId ? ` (session=${group.sessionId})` : ''}`);
    for (const process of group.processes) lines.push(`  ${process.name} ${percent(process.cpu)} ${formatBytes(process.memory)} (pid=${process.pid} ppid=${process.ppid})`);
  }

  for (const proc of snapshot.appProcesses) {
    const label = appProcessLabel(proc.type, proc.name);
    lines.push(`${label} ${percent(proc.cpu)} ${formatBytes(proc.memory)} (pid=${proc.pid})`);
  }

  for (const g of groups) {
    for (const t of g.sessions) {
      for (const e of t.entries) {
        const path = `${g.projectName} / ${t.sessionName} / ${entryLabel(e)}`;
        const parts: string[] = [];
        if (e.pid !== undefined) parts.push(`pid=${e.pid}`);
        if (e.ppid !== undefined) parts.push(`ppid=${e.ppid}`);
        if (e.pid === undefined) parts.push('ssh');
        const suffix = parts.length > 0 ? ` (${parts.join(' ')})` : '';
        lines.push(`${path} ${percent(e.cpu)} ${formatBytes(e.memory)}${suffix}`);
      }
    }
  }

  return lines.join('\n');
}

export function appProcessLabel(type: string, name?: string): string {
  if (type === 'Browser') return 'Main';
  if (type === 'Tab') return 'Renderer';
  if (type === 'GPU') return 'GPU';
  if (type === 'Zygote') return 'Zygote';
  if (type === 'Sandbox helper') return 'Sandbox';
  if (type === 'Utility') return name ?? 'Utility';
  return name ?? type;
}

export function sortAppProcesses(processes: ResourceAppProcess[]): ResourceAppProcess[] {
  return [...processes].sort((a, b) => {
    const labelCompare = appProcessLabel(a.type, a.name).localeCompare(
      appProcessLabel(b.type, b.name)
    );
    if (labelCompare !== 0) return labelCompare;
    return a.pid - b.pid;
  });
}

// A task groups its agent PTY (task ID) and its lifecycle PTYs (workspace ID) in one bucket.
function matchResourceSession(project: ReturnType<typeof appState.projects.projects.get>, scopeId: string) {
  const sessions = project?.mountedProject?.sessionManager.sessions;
  if (!sessions) return;
  const direct = sessions.get(scopeId);
  if (direct) return { id: scopeId, session: direct };
  // Lifecycle scripts use the workspace id, but belong with the owning session.
  for (const [id, session] of sessions) {
    if (session.workspaceId === scopeId) return { id, session };
  }
}

function describeResourceEntry(entry: ResourcePtyEntry, project: ReturnType<typeof appState.projects.projects.get>) {
  const projectKey = project ? entry.projectId : UNKNOWN_PROJECT_ID;
  const projectName = project ? project.name ?? project.data?.name ?? entry.projectId.slice(0, 8) : 'Other';
  const match = matchResourceSession(project, entry.scopeId);
  const bucketKey = match?.id ?? entry.scopeId;
  const sessionName = match ? match.session.displayName : entry.scopeId;
  const conv = match && getPageSessions(match.id)?.sessions.get(entry.leafId);
  const terminal = match && getTerminalsForSession(match.id)?.terminals.get(entry.leafId);
  return {
    projectKey, projectName, bucketKey, sessionName,
    providerId: conv?.data.providerId ?? entry.providerId,
    displayTitle: conv?.data.title ?? terminal?.data.name ?? entry.title,
  };
}

export function buildGroups(entries: ResourcePtyEntry[]): Group[] {
  const projects = appState.projects.projects;
  const byProject = new Map<string, { projectName: string; sessions: Map<string, SessionBucket> }>();

  for (const entry of entries) {
    const { projectKey, projectName, bucketKey, sessionName, providerId, displayTitle } = describeResourceEntry(entry, projects.get(entry.projectId));

    const project = byProject.get(projectKey) ?? {
      projectName,
      sessions: new Map<string, SessionBucket>(),
    };
    const sessionBucket = project.sessions.get(bucketKey) ?? {
      scopeId: bucketKey,
      sessionName,
      entries: [],
      cpuSum: 0,
    };
    sessionBucket.entries.push({ ...entry, sessionName, providerId, displayTitle });
    sessionBucket.cpuSum += entry.cpu;
    project.sessions.set(bucketKey, sessionBucket);
    byProject.set(projectKey, project);
  }

  const groups: Group[] = Array.from(byProject.entries()).map(([projectId, p]) => {
    const sessions = Array.from(p.sessions.values());
    for (const t of sessions) {
      t.entries.sort((a, b) => {
        const labelCompare = entryLabel(a).localeCompare(entryLabel(b));
        if (labelCompare !== 0) return labelCompare;
        return a.ptySessionId.localeCompare(b.ptySessionId);
      });
    }
    sessions.sort(
      (a, b) => a.sessionName.localeCompare(b.sessionName) || a.scopeId.localeCompare(b.scopeId)
    );
    return {
      projectId,
      projectName: p.projectName,
      sessions,
      entryCount: sessions.reduce((n, t) => n + t.entries.length, 0),
    };
  });

  // Keep the "Other" bucket at the end so real projects render first.
  groups.sort((a, b) => {
    if (a.projectId === UNKNOWN_PROJECT_ID) return 1;
    if (b.projectId === UNKNOWN_PROJECT_ID) return -1;
    return a.projectName.localeCompare(b.projectName) || a.projectId.localeCompare(b.projectId);
  });

  return groups;
}
