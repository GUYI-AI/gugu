import { readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { enginePidDir, listLiveProcesses, parseEnginePidfile, shouldReapEngineGroup } from '../../../../foundation/enginePidReap';
import type { ResourceProcess, ResourceProcessRoot } from './process-accounting';

export async function listResourceProcesses(): Promise<ResourceProcess[]> {
  // The resource sampler has never collected on Windows; sharing the process reader keeps that boundary unchanged.
  if (process.platform === 'win32') {
    throw new Error('Windows process-tree collection needs a native implementation');
  }
  return (await listLiveProcesses()).map(({ pid, ppid, command }) => ({ pid, ppid, name: basename(command.split(/\s+/)[0] ?? ''), command }));
}

/** Include reparented engines only with this main owner and the recorded unique endpoint. Read-only. */
export async function collectLedgerResourceRoots(processes: ResourceProcess[]): Promise<ResourceProcessRoot[]> {
  let names: string[];
  try { names = await readdir(enginePidDir()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const live = new Map(processes.map(p => [p.pid, p]));
  const roots: ResourceProcessRoot[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let record;
    try { record = parseEnginePidfile(await readFile(join(enginePidDir(), name), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    if (!record || record.ownerMainPid !== process.pid) continue;
    const actual = live.get(record.pgid);
    if (!actual || !shouldReapEngineGroup({ liveCmdline: actual.command ?? '', recordedArgs: record.args, engineId: record.engineId })) continue;
    roots.push({ id: `engine:${record.pgid}`, pid: record.pgid, kind: 'session', sessionId: record.conversationId, label: `${record.engineId} (${record.conversationId.slice(0, 8)})` });
  }
  return roots;
}
