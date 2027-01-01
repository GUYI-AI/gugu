import { useEffect, useRef, useState } from 'react';
import { replica, useReplica, useReplicas } from '@/lib/replica';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { matchesSessionHistoryFilters, type SessionHistoryGuguRef, type SessionHistoryRow } from '@shared/core/session-history/session-history';
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store';
import { importDeviceChoices, importDeviceState } from '../session-import/import-device';
import { machineArg } from './history-machine-arg';

/** Listed from the cloud for an away computer: only the identity is known, its session is on that computer. */
type IdentityOnly = { agentUserId: string; sessionId?: undefined; projectId?: undefined; runtime?: undefined };

export type ArchivedAgent = (SessionHistoryGuguRef | IdentityOnly) & {
  key: string;
  title: string;
  machine: string;
  device: string;
  offline: boolean;
  archivedAt: number;
  updatedAt: number;
};

const batch = 80;
const readPage = (machine: string, query: string, limit: number) =>
  rpcOn(machineArg(machine)).sessionHistory.list({ source: 'gugu', status: 'archived', mode: 'cached', query, limit });

// One deduplicated, account-scoped snapshot per machine, independent of short-lived search/page keys.
// Compare request start order across query keys, but only within the same account and machine.
let nextRevision = 0;
const knownArchives = replica({
  name: 'knownArchivedAgents',
  scope: 'account',
  networkMode: 'always',
  read: async (_owner, machine: string) => ({
    revision: ++nextRevision,
    rows: (await readPage(machine, '', batch)).rows,
  }),
});

function forgetRestored(machine: string, sessionId: string) {
  // Fence outstanding reads even if there is no cached row yet.
  knownArchives.set([machine], old => ({
    revision: ++nextRevision,
    rows: old?.rows.filter(row => row.gugu?.sessionId !== sessionId) ?? [],
  }));
}

function mergeKnown(previous: SessionHistoryRow[] | undefined, page: Awaited<ReturnType<typeof readPage>>, query: string) {
  const known = new Map(previous?.map(row => [row.key, row]));
  if (page.rows.length >= page.matched) {
    for (const [key, row] of known) {
      if (matchesSessionHistoryFilters(row, { query })) known.delete(key);
    }
  }
  for (const row of page.rows) known.set(row.key, row);
  return [...known.values()];
}

const archives = replica({
  name: 'archivedAgents',
  scope: 'account',
  networkMode: 'always',
  fresh: 0,
  keep: () => 30_000,
  read: async (_owner, machine: string, query: string, limit: number) => {
    const snapshot = knownArchives.at(machine);
    const revision = ++nextRevision;
    const page = await readPage(machine, query, limit);
    snapshot.set(previous => previous && previous.revision > revision
      ? previous
      : { revision, rows: mergeKnown(previous?.rows, page, query) });
    return page;
  },
});

// An archive or restore of a computer that is away happens in the cloud (sessions/listed-session-actions); its own list
// only has what was read before it went.
const cloudArchives = replica({
  name: 'cloudArchivedAgents',
  scope: 'account',
  fresh: 0,
  read: async () => (await import('@/lib/agents/cloudArchival')).listArchivedAgentsInCloud(),
});

export function useArchivedAgents(localLabel: string, query: string) {
  const [limit, setLimit] = useState(batch);
  useEffect(() => setLimit(batch), [query]);
  useEffect(() => remoteHostsStore.start(), []);
  const choices = importDeviceChoices(localLabel, [...remoteHostsStore.hosts.values()].map(host => host.device));
  const reachable = choices.filter(choice => !importDeviceState(choice.id, choices).blocked).map(choice => choice.id);
  const machines = reachable.join('\n');
  useEffect(() => {
    const offs = machines.split('\n').filter(Boolean).map(machine =>
      onMachineEvent(machineArg(machine), sessionChangedChannel, ({ sessionId, changes }) => {
        if (!('archivedAt' in changes)) return;
        if (!changes.archivedAt) forgetRestored(machine, sessionId);
        void archives.reread(machine, query, limit);
      }));
    return () => offs.forEach(off => off());
  }, [machines, query, limit]);
  const readings = useReplicas(archives, reachable.map(machine => [machine, query, limit] as [string, string, number]));
  const byDevice = new Map(reachable.map((id, index) => [id, readings[index]]));
  // How many each machine has for this query, as it last said: a longer page being read says nothing yet.
  const matched = useRef(new Map<string, number>());
  reachable.forEach((id, index) => {
    const read = readings[index];
    if (read?.state === 'value') matched.current.set(id + '\n' + query, read.value.matched);
  });
  const counts = reachable.map(id => matched.current.get(id + '\n' + query) ?? 0);
  // A machine being asked for a longer page is not offline.
  const isOffline = (id: string) => {
    const live = byDevice.get(id);
    return !live || live.state === 'error' || (live.state === 'value' && !!live.error);
  };
  const away = choices.some(({ id }) => isOffline(id));
  const cloud = useReplica(cloudArchives, away ? [] : null);
  const rows = new Map<string, ArchivedAgent>();
  for (const { id, label } of choices) {
    const live = byDevice.get(id);
    const offline = isOffline(id);
    const available = live?.state === 'value' && !live.error
      ? live.value.rows
      : knownArchives.peekValue(id)?.rows.filter(row => matchesSessionHistoryFilters(row, { query }));
    const listed = new Set<string>();
    for (const row of available ?? []) {
      if (!row.gugu || row.status !== 'archived' || row.archivedAt === null) continue;
      const key = id + '/' + row.key;
      if (row.gugu.agentUserId) listed.add(row.gugu.agentUserId);
      rows.set(key, { ...row.gugu, key, title: row.title, machine: id, device: label,
        offline, archivedAt: row.archivedAt, updatedAt: row.updatedAt });
    }
    if (!offline || cloud.state !== 'value') continue;
    for (const { agentUserId, name, deviceId, archivedAt } of cloud.value) {
      if (deviceId !== id || listed.has(agentUserId) || !name.toLowerCase().includes(query.toLowerCase())) continue;
      const key = id + '/' + agentUserId;
      rows.set(key, { agentUserId, key, title: name, machine: id, device: label, offline, archivedAt: Date.parse(archivedAt), updatedAt: Date.parse(archivedAt) });
    }
  }
  // Unread until the longer page is in, ❌ from the moment it is asked for: the list would shrink under the person.
  const unread = counts.some(count => count > limit) || readings.some(read => read.state === 'unknown');
  return {
    agents: [...rows.values()].sort((a, b) => b.archivedAt - a.archivedAt),
    total: unread ? Math.max(rows.size, counts.reduce((sum, count) => sum + count, 0)) : rows.size,
    loadTo: (index: number) => setLimit(current => Math.max(current, Math.ceil((index + batch / 2) / batch) * batch)),
    loading: readings.some(read => read.state === 'unknown'),
    failed: readings.some(read => read.state === 'error' || (read.state === 'value' && read.error)),
    refresh: async () => { await Promise.all(reachable.map(machine => archives.reread(machine, query, limit))); },
    afterRestore: ({ machine, sessionId, offline }: ArchivedAgent) => {
      if (sessionId) forgetRestored(machine, sessionId);
      if (offline) return cloudArchives.reread();
      return archives.reread(machine, query, limit);
    },
  };
}
