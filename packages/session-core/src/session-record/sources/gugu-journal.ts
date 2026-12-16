import { join } from 'node:path';

import { withoutRetiredNotices } from '../../acp/models/turns/session-notice';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import type { SessionRecordLocator, SessionRecordSource } from '../contract';
import { isFile } from './find-file';
import { createJsonlTailSource } from './jsonl-tail-source';
import { SessionRecordNotFoundError, type SessionRecordSourceOptions } from './shared';

/**
 * Gugu's own journal of a session: what no agent record holds. A harness gugu has no reader for, and the turns gugu
 * itself adds to a session (an agent's notification to its owner), are written here, one whole turn per line, only
 * appended: `{ id, at, turn }`. `<root>/<session id>.jsonl`, `providerSessionId` being gugu's session id.
 * `recorded`: a turn the agent's record holds too, kept for how it ended when only the runtime knows that.
 *
 * It is read like any record (the same tail reader); its turns come already folded (`RecordEntry.committed`), and the
 * timeline places them among the record's turns by when they started (`foldJournal`).
 */
export type JournalLine = { id: string; at: number; turn: TranscriptTurn; recorded?: true };

export function createGuguJournalSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions): SessionRecordSource {
  return createJsonlTailSource<null>(locator, options, {
    name: 'gugu',
    resumeVersion: 3,
    committedLines: true,
    resolve: () => resolveJournal(locator),
    initial: () => null,
    decode: (line) => {
      if (typeof line.id !== 'string' || typeof line.at !== 'number' || !line.turn || typeof line.turn !== 'object') return null;
      const turn = line.turn as TranscriptTurn;
      // A notice the host no longer writes is dropped here (RETIRED_SESSION_NOTICE_CODES); a turn that held only such notices is gone.
      const items = withoutRetiredNotices(turn.items ?? []);
      if (items !== turn.items && items.length === 0) return null;
      // A named turn keeps its own id, as every record's copy of it does (@@@turn-identity in the reducer): the running
      // turn, its settled copy and an owner notification sent from it all name it so. Only a counted id restarts with
      // the runtime, so an unnamed turn goes by its line id (`<id>@<start>`).
      const id = turn.referenceId !== undefined ? turn.id : line.id;
      return [{ key: `gugu:${line.id}`, at: line.at, committed: { ...turn, items: [...items], id }, ...(line.recorded === true ? { recorded: true as const } : {}) }];
    },
  });
}

async function resolveJournal(locator: SessionRecordLocator): Promise<string> {
  const paths = locator.roots.map((root) => join(root, `${locator.providerSessionId}.jsonl`));
  for (const path of paths) {
    if (await isFile(path)) return path;
  }
  // A missing journal has no prefix left. TailReader starts at zero and follows the file when it appears.
  if (paths[0]) return paths[0];
  throw new SessionRecordNotFoundError(`no gugu journal: sessionId=${locator.providerSessionId}`, paths);
}
