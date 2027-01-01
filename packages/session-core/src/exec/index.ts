export { createBoundExec, type CreateBoundExecOptions } from './bound-exec';
export {
  type ExecContextOptions,
  type IExecutionContext,
} from './execution-context';
export { NodeExecutionContext } from './node-execution-context';
export { PathLookupIncompleteError } from './path-lookup-error';
export { quotePowerShell } from './powershell-quote';
export { execInProcessGroup, type ProcessGroupExecOptions } from './process-group';
export { killTreeNow, taskkillTree, processAlive, spawnOwnedChild, type OwnedChild, type OwnedChildOptions } from './owned-child';
export {
  diskFileStamp,
  cmdShimArgs,
  diskWindowsShimReader,
  findWindowsCommandPaths,
  isWindowsScript,
  planShellLine,
  resolveWindowsHandoffLaunch,
  type DirectSpawnPlan,
  type WindowsHandoffLaunch,
  type WindowsHandoffOptions,
  type WindowsLauncherOverrides,
} from './windows-launcher';
export {
  resolvePosixNodeScriptEntry,
  resolveWindowsNodeScriptEntry,
  resolveWindowsNodeScriptLaunch,
  type WindowsNodeScriptLaunch,
  type WindowsShimReader,
} from './windows-node-entry';
export {
  ExecError,
  type BoundExec,
  type ExecBufferResult,
  type ExecOptions,
  type ExecResult,
} from './types';
