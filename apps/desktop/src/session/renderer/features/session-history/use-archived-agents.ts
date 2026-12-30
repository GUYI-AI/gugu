import { useEffect, useState } from 'react';
import { replica, useReplicas } from '@/lib/replica';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import type { SessionHistoryGuguRef } from '@shared/core/session-history/session-history';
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

const archives = replica({
  name: 'archivedAgents',
  scope: 'account',
  networkMode: 'always',
  fresh: 0,
  keep: (_machine: string, query: string, limit: number) => !query && limit === batch ? Infinity : 30_000,
  read: (_owner, machine: string, query: string, limit: number) =>
    rpcOn(machineArg(machine)).sessionHistory.list({ source: 'gugu', status: 'archived', mode: 'cached', query, limit }),
});

const batch = 80;
export function useArchivedAgents(localLabel: string, query: string) {
  const [limit, setLimit] = useState(batch);
  useEffect(() => setLimit(batch), [query]);
  useEffect(() => remoteHostsStore.start(), []);
  const choices = importDeviceChoices(localLabel, [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { reachable } = reachableMachines(choices, choices);
  const machines = reachable.join('\n');
  useEffect(() => {
    const offs = machines.split('\n').filter(Boolean).map(machine =>
      onMachineEvent(machineArg(machine), sessionChangedChannel, ({ changes }) => {
        if ('archivedAt' in changes) void archives.reread(machine, query, limit);
      }));
    return () => offs.forEach(off => off());
  }, [machines, query, limit]);
  const readings = useReplicas(archives, reachable.map(machine => [machine, query, limit] as [string, string, number]));
  const byDevice = new Map(reachable.map((id, index) => [id, readings[index]]));
  const rows = new Map<string, ArchivedAgent>();
  for (const { id, label } of choices) {
    const live = byDevice.get(id);
    const cached = live ?? archives.peek(id, query, limit);
    const previous = limit > batch ? archives.peek(id, query, limit - batch) : archives.peek(id, '', batch);
    const reading = cached.state === 'value' ? cached : previous;
    if (reading.state !== 'value') continue;
    for (const row of reading.value.rows) {
      if (!row.gugu || row.status !== 'archived' || row.archivedAt === null) continue;
      const key = id + '/' + row.key;
      rows.set(key, { ...row.gugu, key, title: row.title, machine: id, device: label,
        offline: live?.state !== 'value' || !!reading.error, archivedAt: row.archivedAt, updatedAt: row.updatedAt });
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
    refreshOne: (machine: string) => archives.reread(machine, query, limit),
  };
}
