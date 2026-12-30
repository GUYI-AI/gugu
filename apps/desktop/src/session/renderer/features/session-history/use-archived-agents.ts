import { useEffect, useState } from 'react';
import { replica, useReplicas } from '@/lib/replica';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { matchesSessionHistoryFilters, type SessionHistoryGuguRef, type SessionHistoryRow } from '@shared/core/session-history/session-history';
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store';
import { importDeviceChoices } from '../session-import/import-device';
import { reachableMachines } from './session-history-derive';
import { machineArg } from './history-machine-arg';

export type ArchivedAgent = SessionHistoryGuguRef & {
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

export function useArchivedAgents(localLabel: string, query: string) {
  const [limit, setLimit] = useState(batch);
  useEffect(() => setLimit(batch), [query]);
  useEffect(() => remoteHostsStore.start(), []);
  const choices = importDeviceChoices(localLabel, [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { reachable } = reachableMachines(choices, choices);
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
  const rows = new Map<string, ArchivedAgent>();
  for (const { id, label } of choices) {
    const live = byDevice.get(id);
    const offline = live?.state !== 'value' || !!live.error;
    const available = live?.state === 'value' && !live.error
      ? live.value.rows
      : knownArchives.peekValue(id)?.rows.filter(row => matchesSessionHistoryFilters(row, { query }));
    if (!available) continue;
    for (const row of available) {
      if (!row.gugu || row.status !== 'archived' || row.archivedAt === null) continue;
      const key = id + '/' + row.key;
      rows.set(key, { ...row.gugu, key, title: row.title, machine: id, device: label,
        offline, archivedAt: row.archivedAt, updatedAt: row.updatedAt });
    }
  }
  return {
    agents: [...rows.values()].sort((a, b) => b.archivedAt - a.archivedAt),
    more: readings.some(read => read.state === 'value' && read.value.matched > limit),
    loadMore: () => setLimit(limit + batch),
    loading: readings.some(read => read.state === 'unknown'),
    failed: readings.some(read => read.state === 'error' || (read.state === 'value' && read.error)),
    labelOf: (id: string) => choices.find(choice => choice.id === id)?.label ?? id,
    isOnline: (id: string) => reachable.includes(id),
    refresh: async () => { await Promise.all(reachable.map(machine => archives.reread(machine, query, limit))); },
    afterRestore: ({ machine, sessionId }: ArchivedAgent) => {
      forgetRestored(machine, sessionId);
      return archives.reread(machine, query, limit);
    },
  };
}
