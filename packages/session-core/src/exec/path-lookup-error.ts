/**
 * A Windows PATH lookup that could not finish: some PATH directories (a network share that does not answer) never
 * said whether they exist, and none of the ones that did held the command. "Unknown", not "not installed" — callers
 * must not report the program as missing.
 *
 * @@@strip-only-error - its own file, fields spelled out: the Codex ACP bridge loads windows-launcher.ts with Node's
 * type stripping, which rejects parameter properties (types.ts has them), so the bridge would die at startup.
 */
export class PathLookupIncompleteError extends Error {
  readonly command: string;
  readonly unanswered: readonly string[];
  readonly waitedMs: number;

  constructor(command: string, unanswered: readonly string[], waitedMs: number) {
    super(`could not finish looking up "${command}" on PATH: no answer within ${waitedMs} ms from ${unanswered.join(', ')}`);
    this.name = 'PathLookupIncompleteError';
    this.command = command;
    this.unanswered = unanswered;
    this.waitedMs = waitedMs;
  }
}
