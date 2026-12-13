import { useReplica, type Reading, type Replica } from '@/lib/replica';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useLibraryHost } from '@renderer/features/library/library-host';

/**
 * An existing session follows its host; new sessions follow the library host (null = this computer); one not connected is not asked (its last answer stays drawn).
 */
export function useHostMachine(sessionId?: string | null): { machine: string | null; online: boolean } {
  const remote = useLibraryHost().remote;
  const hostMachine = remote?.deviceId ?? null;
  const machine = sessionId ? machineRegistry.machineOf(sessionId) : hostMachine;
  return { machine, online: machine === null || machine !== hostMachine || remote?.online !== false };
}

/** A reading of the library host's machine (@@@agent-readings: the machine is every such model's first argument); null = nothing to read. */
export function useHostReplica<R extends unknown[], V>(model: Replica<[string | null, ...R], V>, rest: R | null): Reading<V> {
  const { machine, online } = useHostMachine();
  return useReplica(model, rest && [machine, ...rest], { read: online });
}
