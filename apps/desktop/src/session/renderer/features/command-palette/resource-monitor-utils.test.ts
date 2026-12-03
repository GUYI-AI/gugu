import { expect, it, vi } from 'vitest';
import type { ResourcePtyEntry } from '@shared/resource-monitor';
import { createLifecycleScriptTerminalId } from '@shared/core/terminals/terminals';
import { buildGroups, entryLabel } from './resource-monitor-utils';

vi.mock('@renderer/lib/stores/app-state', () => {
  const sessions = new Map([
    ['task', { displayName: 'Working task', workspaceId: 'workspace' }],
  ]);
  const projects = new Map([
    ['known', { name: 'Project', mountedProject: { sessionManager: { sessions } } }],
  ]);
  return { appState: { projects: { projects } } };
});
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getPageSessions: () => ({ sessions: new Map([['agent', { data: { providerId: 'codex', title: 'Live title' } }]]) }),
  getTerminalsForSession: () => undefined,
}));

it('groups a workspace script with its owning task and keeps sampler metadata for an unknown project', () => {
  const sample: ResourcePtyEntry = { projectId: 'known', scopeId: 'task', leafId: 'agent', ptySessionId: 'pty-agent', pid: 1, cpu: 2, memory: 10 };
  const setup = createLifecycleScriptTerminalId('setup');
  const groups = buildGroups([
    { ...sample, projectId: 'missing', scopeId: 'unmounted', ptySessionId: 'pty-other', title: 'Sample title', providerId: 'codex' },
    { ...sample, title: 'Outdated title' },
    { ...sample, scopeId: 'workspace', leafId: setup, ptySessionId: 'pty-setup', cpu: 5 },
  ]);

  expect(groups.map(({ projectName, entryCount }) => ({ projectName, entryCount }))).toEqual([
    { projectName: 'Project', entryCount: 2 }, { projectName: 'Other', entryCount: 1 },
  ]);
  expect(groups[0]!.sessions).toHaveLength(1);
  const [task] = groups[0]!.sessions;
  expect(task).toMatchObject({ scopeId: 'task', sessionName: 'Working task', cpuSum: 7 });
  expect(task!.entries.map(entry => entryLabel(entry))).toEqual(['Live title', 'Setup script']);
  expect(groups[1]!.sessions[0]?.entries[0]).toMatchObject({ providerId: 'codex', displayTitle: 'Sample title' });
});
