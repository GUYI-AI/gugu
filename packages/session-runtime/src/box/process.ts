import { randomUUID } from 'node:crypto';
import { boxContract } from '@gugu/session-core/agents/agent-run-context';
import { HarnessStartupError } from '@gugu/session-core/agents/plugins';
import { initProcessLogging } from '@gugu/session-shared/logger/node';
import { createController, createEventStreamHost, withValidation } from '@gugu/session-wire';
import { serveWorkerProcess, workerValidatePolicy } from '@gugu/session-wire/util/process-runtime';
import { boxed } from './box';

/** The process one sandboxed session's srt runs in: what srt asks about a host does not say whose program asked. */
export function bootBoxProcess(): void {
  void serveWorkerProcess(
    (scope) => {
      const asked = createEventStreamHost(boxContract.asked);
      const waiting = new Map<string, (allow: boolean) => void>();
      scope.add(() => asked.dispose());
      const ask = (host: string) => new Promise<boolean>((resolve) => {
        const id = randomUUID();
        waiting.set(id, resolve);
        asked.emit(undefined, { id, host });
      });
      return withValidation(boxContract, createController(boxContract, {
        wrap: async ({ spawn, plan }) => {
          try {
            const { command, args } = await boxed(spawn, plan, scope, ask);
            return { command, args };
          } catch (error) {
            if (!(error instanceof HarnessStartupError)) throw error;
            return { refused: error.message };
          }
        },
        asked,
        answer: ({ id, allow }) => {
          waiting.get(id)?.(allow);
          waiting.delete(id);
        },
      }), workerValidatePolicy(process.env));
    },
    { logger: initProcessLogging({ name: 'sandbox-box', env: process.env }) }
  );
}
