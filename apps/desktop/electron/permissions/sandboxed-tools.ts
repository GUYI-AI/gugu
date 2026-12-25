import { constants, createWriteStream, existsSync } from 'node:fs'
import { open, readlink, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context'
import { handedPlace, type SessionSandbox } from '../foundation/session-sandbox'
import { CORE_TOOL_RISKS } from './inventory'
import type { AdmittedCall } from './transport'

/**
 * @@@sandboxed-tools - Gugu's tools run in Gugu, outside the sandbox, so every call of a sandboxed session is checked at its
 * grant's transport (`permissionTransport`), App tools and `catalog_call` included.
 *
 * What it may call, by the reviewed kind of each tool (`permissions/inventory.ts`): it may read, write
 * and send as itself. Refused is what runs outside the sandbox, speaks as the owner, reaches the owner's people or
 * changes who may do what; and any tool nobody has reviewed, an App's (`<app>__<tool>`) or a connected service's too.
 */
const ALLOWED = new Set<string>(['discovery', 'read', 'write', 'send'])
/** Fine in spite of their kind, or of having none: a child is sandboxed too, a topic stays in its chat, media goes through Gugu. */
const ALSO_ALLOWED = new Set(['session_spawn', 'topic_open', 'generate_image', 'generate_video', 'transcribe_audio'])
/**
 * Not, in spite of their kind: a page shown to the owner reaches the internet; saved passwords; the owner's friends; what changes
 * a group or steers its agents; and other sessions, whose words may hold anything and whose place is not this one's to change.
 */
const NOT_ALLOWED = new Set(['html_preview', 'session_open_in_tab', 'password_credentials', 'password_fill', 'password_save', 'password_run', 'expert_save',
  'owner_friends_list', 'group_avatar_set', 'group_leave', 'topic_delete',
  'group_announcement_post', 'group_announcement_update', 'group_announcement_delete',
  'activity_list', 'activity_context', 'session_search', 'session_set_parent', 'session_stop'])
/** Allowed without these: another session's words, and what it has scheduled. */
const REFUSED_ARGS: Readonly<Record<string, readonly string[]>> = {
  session_get: ['session_id'], session_children: ['session_id'], schedule_list: ['session_id'], schedule_cancel: ['session_id'],
}
const mayCall = (tool: string) => !NOT_ALLOWED.has(tool)
  && (ALSO_ALLOWED.has(tool) || (Object.hasOwn(CORE_TOOL_RISKS, tool) && ALLOWED.has(CORE_TOOL_RISKS[tool]!.effect)))
const REFUSED = '这个智能体开着沙盒，不能用这个工具'

const FILE_FIELD = /(?:^|_)path$/
const PATH_FIELD = /(?:^|_)(?:path|cwd|dir)$/

/** The arguments with every local path in them replaced by what `visit` answers; `file`: the tool reads what is there. */
async function mapPaths(value: unknown, project: string, visit: (path: string, file: boolean) => Promise<string | undefined>, field = ''): Promise<unknown> {
  if (Array.isArray(value)) {
    const items: unknown[] = []
    for (const item of value) items.push(await mapPaths(item, project, visit, field))
    return items
  }
  if (value && typeof value === 'object') {
    const entries: [string, unknown][] = []
    for (const [name, item] of Object.entries(value)) entries.push([name, await mapPaths(item, project, visit, name)])
    return Object.fromEntries(entries)
  }
  if (typeof value !== 'string') return value
  // Some bridges send an object or a list as its JSON text, and the tools read it so.
  if (/^\s*[[{]/.test(value)) {
    let parsed: unknown
    try { parsed = JSON.parse(value) } catch { /* plain words */ }
    if (parsed) {
      const mapped = JSON.stringify(await mapPaths(parsed, project, visit, field))
      return mapped === JSON.stringify(parsed) ? value : mapped
    }
  }
  const named = value.trim().replace(/^~(?=$|[\\/])/, homedir())
  if (!named || !(PATH_FIELD.test(field) || (isAbsolute(named) && existsSync(named)))) return value
  return await visit(isAbsolute(named) ? named : `${project}${sep}${named}`, FILE_FIELD.test(field)) ?? value
}

const isWithin = (file: string, folder: string) => file === folder || file.startsWith(folder + sep)

/** Arguments as the tools read them: some bridges send an object as its JSON text. */
function asObject(args: unknown): Record<string, unknown> {
  let value = args
  if (typeof value === 'string') try { value = JSON.parse(value) } catch { /* the tool refuses it itself */ }
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** macOS `O_NOFOLLOW_ANY` (sys/fcntl.h): the open fails if any part of the path is a link. */
const NO_LINK_ANYWHERE = 0x20000000

/**
 * @@@checked-copy - the tool reads the very file that was checked. The agent can put a link in the project between a check
 * and the tool's own open, so the file is opened here, once, and the system says where the open file is: a path looked up
 * again could be another file by then. The tool is given a copy made from that open file, in a folder the agent cannot write.
 */
async function checkedCopy(plan: AgentSandboxPlan, path: string, allowed: (path: string) => Promise<string>): Promise<string> {
  const mac = process.platform === 'darwin'
  // Not blocking: opening a pipe would wait for its other end.
  const file = await open(await allowed(path), constants.O_RDONLY | constants.O_NONBLOCK | (mac ? NO_LINK_ANYWHERE : 0))
  try {
    if (!mac) await allowed(await readlink(`/proc/self/fd/${file.fd}`))
    if (!(await file.stat()).isFile()) throw new Error(`这个智能体开着沙盒，只能用普通文件：${path}`)
    const copy = await handedPlace(plan, path)
    await pipeline(file.createReadStream({ autoClose: false }), createWriteStream(copy, { mode: 0o600 }))
    return copy
  } finally {
    await file.close()
  }
}

/** The call as its tool may get it; throws, in words the agent reads, when the session may not make it. */
export async function admitSandboxedTool(plan: SessionSandbox | undefined, tool: string, args: unknown): Promise<AdmittedCall> {
  if (!plan) return { args }
  if (plan === 'starting') throw new Error('这个智能体开着沙盒，会话还没启动好，请稍后再试')
  if (tool === 'catalog_call') {
    const call = asObject(args)
    const inner = await admitSandboxedTool(plan, String(call.tool ?? '').trim(), call.args)
    return { ...inner, args: { ...call, args: inner.args } }
  }
  if (!mayCall(tool)) throw new Error(REFUSED)
  const given = asObject(args)
  const refused = REFUSED_ARGS[tool]?.find(name => given[name] !== undefined)
  if (refused) throw new Error(`这个智能体开着沙盒，用这个工具时不能带 ${refused}`)
  const [folders, hidden] = await Promise.all([[...plan.write, ...plan.read], plan.hide].map(paths =>
    Promise.all(paths.map(path => requireAgentFileAccess(path)))))
  const allowed = async (path: string) => {
    const file = await requireAgentFileAccess(path)
    if (!folders!.some(folder => isWithin(file, folder)) || hidden!.some(secret => isWithin(file, secret))) {
      throw new Error(`这个智能体开着沙盒，只能用项目文件夹里的文件：${path}`)
    }
    return file
  }
  const copies: string[] = []
  const release = async () => { for (const copy of copies) await rm(dirname(copy), { recursive: true, force: true }) }
  try {
    return { release, args: await mapPaths(args, plan.write[0]!, async (path, file) => {
      // `link/..` means one file to the system and another to path.join: the tool could open the one not checked here.
      if (path.split(/[\\/]/).includes('..')) throw new Error(`这个智能体开着沙盒，文件路径里不能有 ..：${path}`)
      if (!file) return void await allowed(path)
      copies.push(await checkedCopy(plan, path, allowed))
      return copies.at(-1)
    }) }
  } catch (error) {
    await release()
    throw error
  }
}
