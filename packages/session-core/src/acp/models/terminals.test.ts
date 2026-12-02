import { expect, it } from 'vitest';
import type { TranscriptTurn } from './turns/turn';
import { withReferencedTerminals, type TerminalState } from './terminals';

const terminal = (output: string, exited = false, truncated = false): TerminalState => ({
  terminalId: 't1', owner: 'agent', canKill: true, command: 'npm run dev', args: [], cwd: '/w', output, truncated,
  exitStatus: exited ? { exitCode: 0, signal: null } : null,
});
const turn = { id: 'S:turn:1', seq: 1, initiator: 'user', startedAt: 1, endedAt: 2, outcome: { kind: 'error', reason: 'quota' },
  items: [{ kind: 'tool', id: 'S:turn:1:tool:a', seq: 0, toolCallId: 'a', terminalId: 't1' }] } as unknown as TranscriptTurn;

// A committed turn changed is a committed turn sent again, whole, to everything that keeps turns (the session journal
// appended it as a new line each time). Output a terminal writes after its turn committed reaches the live view by the
// live terminals; the turn keeps the copy it took, and takes the terminal once more when it exits.
it('keeps a committed turn as it is while its terminal writes, and takes the terminal again once when it exits', () => {
  const first = withReferencedTerminals(turn, [terminal('ready\n')]);
  expect(first.terminals).toEqual([expect.objectContaining({ output: 'ready\n', exitStatus: null, canKill: false })]);
  let current = first;
  for (let n = 0; n < 5; n++) current = withReferencedTerminals(current, [terminal(`ready\n${'x'.repeat(n + 1)}`)]);
  expect(current).toBe(first);
  const exited = withReferencedTerminals(current, [terminal('ready\nxxxxxx\ndone\n', true)]);
  expect(exited).not.toBe(first);
  expect(exited.terminals).toEqual([expect.objectContaining({ output: 'ready\nxxxxxx\ndone\n', exitStatus: { exitCode: 0, signal: null } })]);
  // The session's output budget trims an old terminal's live output later: the stored copy stays whole.
  expect(withReferencedTerminals(exited, [terminal('done\n', true, true)])).toBe(exited);
});
