export type ExecOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type ExecResult = {
  stdout: string;
  stderr: string;
  processGroupResidualCount?: number;
};

export type ExecBufferResult = {
  stdout: Buffer;
  stderr: string;
};

export class ExecError extends Error {
  constructor(
    readonly file: string,
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stdout: string,
    readonly stderr: string,
    options?: ErrorOptions
  ) {
    super(`${file} ${args.join(' ')} failed (exit ${exitCode ?? 'unknown'})`, options);
    this.name = 'ExecError';
  }
}

export type BoundExec = {
  readonly file: string;
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  exec(args: string[], options?: ExecOptions): Promise<ExecResult>;
  execStreaming(
    args: string[],
    onStdout: (chunk: string) => boolean | void,
    options?: ExecOptions
  ): Promise<void>;
  execBuffer(args: string[], options?: ExecOptions): Promise<ExecBufferResult>;
  withCwd(cwd: string): BoundExec;
};

/**
 * A Windows PATH lookup that could not finish: some PATH directories (a network share that does not answer) never
 * said whether they exist, and none of the ones that did held the command. "Unknown", not "not installed" — callers
 * must not report the program as missing.
 */
export class PathLookupIncompleteError extends Error {
  constructor(readonly command: string, readonly unanswered: readonly string[], readonly waitedMs: number) {
    super(`could not finish looking up "${command}" on PATH: no answer within ${waitedMs} ms from ${unanswered.join(', ')}`);
    this.name = 'PathLookupIncompleteError';
  }
}
