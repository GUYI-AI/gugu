export type ExecOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** A step of what the person did, where the command alone cannot say so: it runs as in their terminal. */
  person?: boolean;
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
  /** The program that runs these args, for a caller that starts it itself. */
  program(args: readonly string[]): Promise<string>;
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
