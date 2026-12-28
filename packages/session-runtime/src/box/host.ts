import { boxContract, type AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import { HarnessStartupError, type AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import type { Logger } from '@gugu/session-shared/logger';
import type { Scope } from '@gugu/session-wire/util';
import { spawnWorker } from '@gugu/session-wire/worker';

/**
 * This launch in a box that a process of its own holds (`process.ts`), for as long as `scope`. No plan (the sandbox is off)
 * returns the very spawn it was given. `ask`'s signal ends with the box.
 */
export async function boxedSpawn(
  spawn: AgentHostAcpSpawn,
  plan: AgentSandboxPlan | undefined,
  scope: Scope,
  box: { entry: string; ask: (host: string, signal: AbortSignal) => Promise<boolean>; logger: Logger }
): Promise<AgentHostAcpSpawn> {
  if (!plan) return spawn;
  const worker = await spawnWorker({
    name: 'sandbox-box',
    contract: boxContract,
    entry: box.entry,
    scope,
    env: { ELECTRON_RUN_AS_NODE: '1' },
    // A box that ends takes the network with it: the program inside stays inside.
    supervision: { restart: 'never' },
  });
  const gone = new AbortController();
  worker.scope.add(() => gone.abort());
  worker.scope.add(await worker.client.asked.subscribe(undefined, {
    onEvent: ({ id, host }) => {
      void box.ask(host, gone.signal)
        .then(async (allow) => { if (!gone.signal.aborted) await worker.client.answer({ id, allow }); })
        .catch((error: unknown) => box.logger.warn('sandbox: an answer did not reach the box', { host, error: String(error) }));
    },
  }));
  const { command, args, env, cwd, executable } = spawn;
  const wrapped = await worker.client.wrap({ spawn: { command, args, env, cwd, executable }, plan });
  if ('refused' in wrapped) throw new HarnessStartupError(wrapped.refused);
  return { ...spawn, ...wrapped };
}
