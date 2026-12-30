import { useEffect } from 'react';
import { replica, useReplicas } from '@/lib/replica';
import { onMachineEvent, rpcOn } from '@renderer/lib/ipc';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import type { SessionHistoryRow, SessionHistoryGuguRef } from '@shared/core/session-history/session-history';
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
  read: async (_owner, machine: string) => {
    const rows: SessionHistoryRow[] = [];
    const api = rpcOn(machineArg(machine)).sessionHistory;
    for (;;) {
      const page = await api.list({ source: 'gugu', status: 'archived', mode: 'cached', limit: 200, offset: rows.length });
      rows.push(...page.rows);
      if (!page.rows.length || rows.length >= page.matched) return rows;
    }
  },
});

export function useArchivedAgents(localLabel: string) {
  useEffect(() => remoteHostsStore.start(), []);
  const choices = importDeviceChoices(localLabel, [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { reachable } = reachableMachines(choices, choices);
  const machines = reachable.join('\n');
  useEffect(() => {
    const offs = machines.split('\n').filter(Boolean).map(machine =>
      onMachineEvent(machineArg(machine), sessionChangedChannel, ({ changes }) => {
        if ('archivedAt' in changes) void archives.reread(machine);
      }));
    return () => offs.forEach(off => off());
  }, [machines]);
  const readings = useReplicas(archives, reachable.map(machine => [machine] as [string]));
  const byDevice = new Map(reachable.map((id, index) => [id, readings[index]]));
  const rows = new Map<string, ArchivedAgent>();
  for (const { id, label } of choices) {
    const live = byDevice.get(id);
    const reading = live ?? archives.peek(id);
    if (reading.state !== 'value') continue;
    for (const row of reading.value) {
      if (!row.gugu || row.status !== 'archived' || row.archivedAt === null) continue;
      const key = id + '/' + row.key;
      rows.set(key, { ...row.gugu, key, title: row.title, machine: id, device: label,
        offline: !live || !!reading.error, archivedAt: row.archivedAt, updatedAt: row.updatedAt });
    }
  }
  return {
    agents: [...rows.values()].sort((a, b) => b.archivedAt - a.archivedAt),
    loading: readings.some(read => read.state === 'unknown'),
    failed: readings.some(read => read.state === 'error' || (read.state === 'value' && read.error)),
    labelOf: (id: string) => choices.find(choice => choice.id === id)?.label ?? id,
    isOnline: (id: string) => reachable.includes(id),
    refresh: async () => { await Promise.all(reachable.map(machine => archives.reread(machine))); },
    refreshOne: (machine: string) => archives.reread(machine),
  };
}
