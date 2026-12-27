import { resolve } from 'node:path';
import {
  createBoundExec,
  type BoundExec,
  type ExecBufferResult,
  type ExecOptions,
  type ExecResult,
} from '@gugu/session-core/exec';
import { gitProgram } from '@main/core/acp/sandboxed-git';
import { getGitExecutable } from '@main/core/utils/exec';
import { detectSshAuthSock } from '@main/utils/shellEnv';
import { loginShellEnv } from '@main/utils/userEnv';
import { reviewGitEnv } from './review-git-env';

/** What a person does with git (`@@@git-program`). Anything not here is a read. */
const PERSONS = new Set([
  'add', 'checkout', 'clean', 'clone', 'commit', 'fetch', 'init', 'merge', 'pull', 'push', 'reset', 'switch',
  'branch -d', 'branch -D', 'branch --set-upstream-to', 'branch --unset-upstream', 'remote add', 'remote set-url',
]);

/** The command git is asked for, after its own options, and the folder `-C` sends it to. */
function asked(cwd: string, args: readonly string[]): { folder: string; persons: boolean } {
  let at = 0, folder = cwd;
  for (; args[at]?.startsWith('-'); at++) {
    if (args[at] === '-C') folder = resolve(folder, args[++at]!);
    else if (args[at] === '-c') at++;
  }
  const [command, next = ''] = args.slice(at);
  return { folder, persons: PERSONS.has(command!) || PERSONS.has(`${command} ${next.split('=')[0]}`) };
}

/** The local machine's git: each command runs where `@@@git-program` puts it. */
export class RoutedGitExec implements BoundExec {
  /** 每次取:登录 shell 快照会在装完 agent 后重采一次。 */
  get env(): NodeJS.ProcessEnv {
    return reviewGitEnv({ processEnv: process.env, loginShellEnv: loginShellEnv(), sshAuthSock: detectSshAuthSock });
  }

  constructor(
    readonly cwd: string,
    private readonly connectionId?: string
  ) {}

  async program(args: readonly string[], options?: ExecOptions): Promise<string> {
    const { folder, persons } = asked(this.cwd, args);
    return persons || options?.person ? getGitExecutable(this.connectionId) : gitProgram(folder);
  }

  async exec(args: string[], options?: ExecOptions): Promise<ExecResult> {
    return (await this.current(args, options)).exec(args, options);
  }

  async execStreaming(
    args: string[],
    onStdout: (chunk: string) => boolean | void,
    options?: ExecOptions
  ): Promise<void> {
    return (await this.current(args, options)).execStreaming(args, onStdout, options);
  }

  async execBuffer(args: string[], options?: ExecOptions): Promise<ExecBufferResult> {
    return (await this.current(args, options)).execBuffer(args, options);
  }

  withCwd(cwd: string): BoundExec {
    return new RoutedGitExec(cwd, this.connectionId);
  }

  private async current(args: readonly string[], options?: ExecOptions): Promise<BoundExec> {
    return createBoundExec({ file: await this.program(args, options), cwd: this.cwd, env: this.env });
  }
}
