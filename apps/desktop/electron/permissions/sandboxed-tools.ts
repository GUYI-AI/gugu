import { createWriteStream, existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openChecked } from '@gugu/core/local/files/openChecked'
import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context'
import { handedPlace, type SessionSandbox } from '../foundation/session-sandbox'
import { CORE_TOOL_RISKS } from './inventory'
import type { AdmittedCall } from './transport'

/**
 * @@@sandboxed-tools - Gugu's tools run in Gugu, outside the sandbox, so every call of a sandboxed session is checked at its
 * grant's transport (`permissionTransport`), App tools and `catalog_call` included.
 *
 * Refused is any tool nobody has reviewed, an App's (`<app>__<tool>`) or a connected service's too; and of the others only
 * what goes round the sandbox: it has something outside run a program or open a page, reads or writes files outside the
 * project, hands over keys, works another computer, speaks as the owner, or brings anyone into a group (what writes to a
 * group is held to that in `requireSeat`, gugu-im-server.mjs). Each refusal says why and what to do instead.
 */
const REFUSED: Readonly<Record<string, string>> = Object.fromEntries(([
  ['js js_reset', '它操作的是沙盒外的页面和软件。需要的话，请主人自己操作，或者交给没开沙盒的智能体'],
  ['session_open_in_tab html_preview', '页面会在沙盒外打开，还能上网。请把文件留在项目里，告诉主人路径'],
  ['app_create app_pack app_install app_manage', 'App 在沙盒外运行。请主人自己来做'],
  ['password_run password_fill', '密码会在沙盒外用掉。请主人自己来做'],
  ['password_credentials password_save', '沙盒里不能查看或改动保存的密码。请主人在设置里处理'],
  ['group_webhook group_bot', '它会拿到群的钥匙。请主人自己设置'],
  ['activity_context session_search', '里面有别的会话说过的话。请主人把需要的内容发给你'],
  ['group_folder_add', '它能把别处的文件夹挂进群。请主人自己挂'],
  ['device_call', '它直接操作电脑。请主人自己操作，或者交给没开沙盒的智能体'],
  ['expert_save', '存下的专家会在沙盒外用。请把内容写成项目里的文件，请主人来存'],
  ['message_send_as_owner', '它不经主人确认就用主人的名义发消息。请把要说的话给主人，由主人来发'],
  ['message_invite group_add_agent group_join_decide contact_friend', '沙盒里的智能体不能让谁进群，包括它自己。请主人自己拉'],
] as const).flatMap(([tools, why]) => tools.split(' ').map((tool) => [tool, why])))
/** Reviewed, and not in the inventory: what they make goes through Gugu. */
const MEDIA = new Set(['generate_image', 'generate_video', 'transcribe_audio'])
/** Allowed without this argument, or with an empty list. */
const REFUSED_WITH: Readonly<Record<string, readonly [name: string, why: string]>> = {
  session_get: ['session_id', '会看到别的会话说过的话。名字和状态可以用 session_peers 看'],
  session_children: ['session_id', '会看到别的会话说过的话。名字和状态可以用 session_peers 看'],
  schedule_list: ['session_id', '会看到别的会话排了什么。只能看自己排的'],
  schedule_cancel: ['session_id', '会取消别的会话排的事。只能取消自己排的，别的请主人来'],
  group_create: ['members', '沙盒里的智能体不能拉人进群。请先建只有主人和你的群，再请主人拉人'],
}

function requireAllowed(tool: string, args: Record<string, unknown>): void {
  const why = Object.hasOwn(REFUSED, tool) ? REFUSED[tool]
    : !Object.hasOwn(CORE_TOOL_RISKS, tool) && !MEDIA.has(tool) ? '它在沙盒外运行。请主人自己来做，或者交给没开沙盒的智能体'
      : Object.hasOwn(REFUSED_WITH, tool) && ![undefined, '[]'].includes(JSON.stringify(args[REFUSED_WITH[tool]![0]])) ? `带 ${REFUSED_WITH[tool]!.join(' ')}` : undefined
  if (why) throw new Error(`这个智能体开着沙盒，不能这样用 ${tool}：${why}。`)
}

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

/** The tool is given a copy, made from the very file that was checked (`openChecked`), in a folder the agent cannot write. */
async function checkedCopy(plan: AgentSandboxPlan, path: string, allowed: (path: string) => Promise<string>): Promise<string> {
  const file = await openChecked(path, allowed)
  try {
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
  requireAllowed(tool, asObject(args))
  const folders = await Promise.all([...plan.write, ...plan.read].map(path => requireAgentFileAccess(path)))
  const allowed = async (path: string) => {
    const file = await requireAgentFileAccess(path)
    if (!folders.some(folder => isWithin(file, folder))) {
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
