import { homedir } from 'node:os'
import { isAbsolute, sep } from 'node:path'
import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import type { SessionSandbox } from '../foundation/session-sandbox'

/**
 * @@@sandboxed-tools - Gugu's tools run in Gugu, outside the sandbox, so every call of a sandboxed session is checked at its
 * grant's transport (`permissionTransport`), `catalog_call` included. Refused is what goes round the sandbox: what runs a
 * program outside it, an App's tools (`<app>__<tool>`) and connected services among them, hands over a password, or reads
 * other sessions; and a file outside the project.
 */
const OUTSIDE = '它在沙盒外运行。请主人自己来做，或者交给没开沙盒的智能体'
const REFUSED: Readonly<Record<string, string>> = {
  js: OUTSIDE, js_reset: OUTSIDE, device_call: OUTSIDE, app_create: OUTSIDE, app_pack: OUTSIDE, app_install: OUTSIDE, app_manage: OUTSIDE,
  password_run: '密码会在沙盒外用掉。请主人自己来做', password_fill: '密码会在沙盒外用掉。请主人自己来做',
  password_credentials: '沙盒里不能查看或改动保存的密码。请主人在设置里处理', password_save: '沙盒里不能查看或改动保存的密码。请主人在设置里处理',
  activity_context: '里面有别的会话说过的话。请主人把需要的内容发给你', session_search: '里面有别的会话说过的话。请主人把需要的内容发给你',
}

const PATH_FIELD = /(?:^|_)(?:path|cwd|dir)$/

/** The local paths in a call. Some bridges send `args` or `files` as JSON text, and the tools read it so. */
function pathsIn(value: unknown, field: string): string[] {
  if (typeof value === 'string') {
    if (PATH_FIELD.test(field)) return value.trim() ? [value.trim()] : []
    if (field !== 'args' && field !== 'files') return []
    try { return pathsIn(JSON.parse(value), '') } catch { return [] }
  }
  if (Array.isArray(value)) return value.flatMap((item) => pathsIn(item, field))
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([name, item]) => pathsIn(item, name)) : []
}

/** Throws, in words the agent reads, when a session with this sandbox may not make the call. */
export async function admitSandboxedTool(plan: SessionSandbox | undefined, name: string, args: unknown): Promise<void> {
  if (!plan) return
  if (plan === 'starting') throw new Error('这个智能体开着沙盒，会话还没启动好，请稍后再试')
  const tool = name === 'catalog_call' ? String((args as { tool?: unknown } | undefined)?.tool ?? '').trim() : name
  const why = tool.includes('__') ? OUTSIDE : Object.hasOwn(REFUSED, tool) ? REFUSED[tool] : undefined
  if (why) throw new Error(`这个智能体开着沙盒，不能用 ${tool}：${why}。`)
  const folders = await Promise.all([...plan.write, ...plan.read].map((path) => requireAgentFileAccess(path)))
  for (const said of pathsIn(args, 'args')) {
    const path = said.replace(/^~(?=$|\/)/, homedir())
    const file = await requireAgentFileAccess(isAbsolute(path) ? path : `${plan.write[0]}${sep}${path}`)
    if (!folders.some((folder) => file === folder || file.startsWith(folder + sep))) throw new Error(`这个智能体开着沙盒，只能用项目文件夹里的文件：${said}`)
  }
}
