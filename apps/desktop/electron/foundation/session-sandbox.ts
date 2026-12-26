import { copyFile, mkdtemp } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context'

/**
 * @@@session-sandbox - which running sessions are sandboxed. What Gugu's own tools do for them: `permissions/sandboxed-tools.ts`.
 */
export type SessionSandbox = AgentSandboxPlan | 'starting'
/** `launch` is the start that said so: a late end of an older one leaves the record of the start after it alone. */
const launches = new Map<string, { sandbox: SessionSandbox | 'open'; launch: object }>()
export const sessionSandbox = (sessionId: string): SessionSandbox | undefined => {
  const sandbox = launches.get(sessionId)?.sandbox
  return sandbox === 'open' ? undefined : sandbox
}

/**
 * Whether this session's engine, as launched now, runs in the sandbox (a terminal never does): what the launch was given, not a setting.
 * null = it is not running, or its launch has not got that far; never to be reported as either answer.
 */
export function sessionLaunchSandboxed(sessionId: string): boolean | null {
  const sandbox = launches.get(sessionId)?.sandbox
  return sandbox === undefined || sandbox === 'starting' ? null : sandbox !== 'open'
}

/**
 * Said at every engine start, so the answer is how this session's engine really runs.
 * 'starting' comes before the session's tools work again: until its plan is known, it may call none.
 */
export function recordSessionSandbox(sessionId: string, sandbox: SessionSandbox | 'open', launch: object): void {
  launches.set(sessionId, { sandbox, launch })
}

/** Whether a sandboxed engine runs now that can write this folder. */
export const sandboxRunsIn = (folder: string): boolean => [...launches.values()].some(({ sandbox }) =>
  typeof sandbox === 'object' && (folder === sandbox.write[0] || folder.startsWith(sandbox.write[0] + sep)))

/** The launch is over. A sandboxed session's tools stay shut until its next start has a plan. */
export function endSessionSandbox(sessionId: string, launch: object): void {
  const last = launches.get(sessionId)
  if (last?.launch !== launch) return
  if (last.sandbox === 'open') launches.delete(sessionId)
  else launches.set(sessionId, { sandbox: 'starting', launch })
}

/** Gugu's own local services, open to a sandboxed engine: its tools and the platform model relay. Each asks for its own key. */
const services = new Set<string>()
export const openToSandbox = (url: string): void => { services.add(new URL(url).host) }
export const sandboxServices = (): string[] => [...services]

export const SANDBOX_STAYS_ON = '这个智能体开着沙盒，它开的会话也必须开，不能关。'
export const SANDBOX_SAME_FOLDER = '这个智能体开着沙盒，它开的会话只能在它自己的文件夹里，也不能开在别的电脑上。'
export const SANDBOX_SEAT_UNKNOWN = '这个智能体开着沙盒，没查到它在不在那个群，所以没有开会话。请稍后再试，或者请主人来开。'
export const SANDBOX_CHAT_ONLY = '终端还不支持沙盒，开着沙盒的会话只能用聊天。'

/** A new place for a file of this name in the folder a sandboxed session can read and never write. */
export const handedPlace = async (plan: AgentSandboxPlan, file: string): Promise<string> => join(await mkdtemp(join(plan.handed, 'file-')), basename(file))

/** A file Gugu saved for the agent, at a path it can read: in the sandbox, this one file is copied to where it can only read. */
export async function handFileToSession(sessionId: string, file: string): Promise<string> {
  const plan = sessionSandbox(sessionId)
  if (!plan) return file
  if (plan === 'starting') throw new Error('这个智能体开着沙盒，会话还没启动好，请稍后再试')
  const copy = await handedPlace(plan, file)
  await copyFile(file, copy)
  return copy
}
