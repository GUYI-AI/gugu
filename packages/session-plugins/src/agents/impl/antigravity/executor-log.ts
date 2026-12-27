import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import type { AcpClientFactory } from '@gugu/session-core/agents/plugins';
import { log } from '@gugu/session-shared/logger';
import { agyRefusals } from './refusal';

/** agy 1.6.4, in its own log (`--log-file`): the executor gave up on a conversation. */
const EXECUTOR_ERROR = /^E\d{4} .*\] agent executor error: (?:generating and executing: )?(.+?)\r?$/gm;

/**
 * @@@agy-failed-turn - `agy acp` (1.6.4) answers a turn it gave up on with `end_turn`; all the protocol carries is a
 * reply chunk `\n⚠ <message>\n`, which a model's own streamed text can equal byte for byte, so reply text decides
 * nothing here. A turn failed when both hold:
 *  · agy logged an executor error during the turn. A subagent's failure logs the same line, so this alone is not enough;
 *  · no usage report followed the turn's last output. agy reports usage after every model call that completed, and
 *    none after one that was refused.
 * The log line is written before the prompt's answer (measured against a fake endpoint).
 *
 * For a refused account agy logs the body, with the page that lifts the refusal, for the quota it reads when a session
 * opens, not for the model call (1.6.4, measured). The same sentence in both ties that page to the failed turn.
 */
export function withLoggedTurnFailures(toClient: AcpClientFactory, logFile: string | undefined): AcpClientFactory {
  if (!logFile) return toClient;
  return (agent) => {
    const client = toClient(agent);
    const turns = new Map<string, { from: number; completed: boolean }>();
    return {
      ...client,
      sessionEvent: (params) => {
        const { sessionId, event } = params;
        if (event.kind === 'agent_state' && event.state === 'running') {
          turns.set(sessionId, { from: sizeOf(logFile), completed: false });
        }
        const turn = turns.get(sessionId);
        if (turn) {
          if (event.kind === 'usage') turn.completed = true;
          else if (event.kind === 'message' || event.kind === 'tool_call' || event.kind === 'tool_update') turn.completed = false;
        }
        if (!turn || event.kind !== 'agent_state' || event.state !== 'idle') return client.sessionEvent(params);
        turns.delete(sessionId);
        const failure = event.stopReason === 'end_turn' && !turn.completed
          // The last one: a subagent's refusal can precede the one that ended the turn.
          ? [...readFrom(logFile, turn.from).matchAll(EXECUTOR_ERROR)].at(-1)?.[1]
          : undefined;
        if (!failure) return client.sessionEvent(params);
        const helpLink = agyRefusals(readFrom(logFile, 0)).findLast((refusal) => failure.includes(refusal.message))?.helpLink;
        client.sessionEvent({
          ...params,
          event: {
            ...event,
            stopReason: 'error',
            error: { name: 'AntigravityExecutorError', message: failure },
            ...(helpLink ? { _meta: { ...event._meta, helpLink } } : {}),
          },
        });
      },
    };
  };
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('Antigravity log cannot be read', { file, error });
    return 0;
  }
}

/** What agy wrote since `from`. An unreadable log leaves the turn as agy answered it, and says so. */
function readFrom(file: string, from: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const added = Buffer.alloc(Math.max(0, fstatSync(fd).size - from));
    return added.toString('utf8', 0, readSync(fd, added, 0, added.length, from));
  } catch (error) {
    log.warn('Antigravity log cannot be read; a failed turn may show as a reply', { file, error });
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
