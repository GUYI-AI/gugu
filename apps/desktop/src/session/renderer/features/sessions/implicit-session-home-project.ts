/**
 * Why a machine's task workspace (the hidden app-owned project a task runs in when it names no folder) could not be
 * made ready. The local one is no longer made from the renderer: every Agent is born with a folder (owner 12-04); the
 * other machine's is still ensured by use-machine-create-target.
 */

type ImplicitSessionHomeProjectFailure =
  /** 解析成功但没有可用的工作区 id —— 只能请用户自己选一个项目。 */
  | 'unavailable'
  | 'pending'
  | 'create-failed'
  | 'open-failed';

export class ImplicitSessionHomeProjectError extends Error {
  constructor(
    readonly reason: ImplicitSessionHomeProjectFailure,
    readonly detail?: string
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'ImplicitSessionHomeProjectError';
  }
}
