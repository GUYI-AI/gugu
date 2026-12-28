// catalog_* —— 咕咕 MCP 的渐进披露。原生 tools/list 按角色列固定集合,其余经 catalog_* 取用。
// 同角色的清单不随 grant 或目录内容变,复用模型前缀。目录来源由 CatalogSource 现取。

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  Tool,
  ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js'
import { join } from 'node:path'
import { z } from 'zod'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
// @ts-expect-error -- the MCP tool implementation is an untyped ESM module.
import { advertisedTool } from './gugu-im-server.mjs'
import { JS_APPS } from '../../src/session/shared/extensions/js-apps'
import { bestKeywordMatches, queryWords } from '../../src/session/shared/extensions/query-score'
import { firstSentence } from './first-sentence'
import { listWindowShape, windowList } from './list-window.mjs'
import { assertMcpToolDescriptionWithinBudget } from './mcp-tool-description-budget.mjs'
import { toolFamilyWords } from './register-gugu-tool.mjs'

/**
 * 原生列出的工具。投递信封、平台提示词、会话自述块、身份块里点名的必须在这里;其余按真实用量挑
 * 多数会话都会用到的(#6614 的读数)。不在这里的已注册工具只进目录,按原名 tools/call 仍然能调。
 */
export const GUGU_LISTED_TOOLS: ReadonlySet<string> = new Set([
  'message_send', 'download_file', 'file_put', 'message_history', 'message_search', 'message_members',
  'message_conversations', 'message_rules', 'profile_whoami', 'sticker_catalog',
  // Acting for the owner (message_send_as_owner, owner_friends_list, contact_friend, message_invite) and topics are in the
  // catalog (MCP surface review 11-16: 0–10 calls in 454 sessions); the catalog_list description and the platform prompt point there.
  'session_message', 'session_spawn', 'session_open_in_tab', 'session_get', 'session_peers', 'session_children',
  // Native device inspection/execution. The coordinator role does not register device_call;
  // executors keep it. This set only selects from tools that their server actually registered.
  'device_actions', 'device_call',
  // #7221 「明早 8 点提醒我」:答应了以后的事,得在当场就找得到这把工具 —— 藏进目录,agent 会改用自己 harness 的定时器,
  // 进程一停就没了。看与取消不常用,留在目录。
  'schedule_create',
  // app_create / app_install 曾因 L5 S1(做 App 的路上 2 次调用花在 catalog_list + 当时的 catalog_describe)列在这里;#7335 退回目录:
  // 两个合计约 900 token 每个会话都付,做 App 的会话很少(d22 三周 0 次调用),那 2 次调用只在做 App 时才花。
  'guide_read', 'js', 'js_reset',
  'catalog_list', 'catalog_call',
])

/**
 * Tool names that are gone, and what does their job now. Not registered anywhere: a call by an old name (an agent's memory,
 * an old skill) is refused with the new way, never served by a second path.
 */
const RETIRED_TOOLS: Readonly<Record<string, string>> = {
  message_send_file: 'message_send with file or file_path (its text is the caption)',
  message_send_file_as_owner: 'message_send_as_owner with file_path',
  guide_topics: 'guide_read without a topic',
  catalog_describe: 'catalog_list with the exact tool name as name',
  project_create: 'group_folder_add with the existing group and an owned device',
  project_list: 'group_folder_list with the group',
  project_get: 'group_folder_list with the group',
  group_folder_get: 'group_folder_list with the group',
  project_add_folder: 'group_folder_add',
  project_add_device: 'group_folder_add with device',
  group_device_add: 'group_folder_add with device',
  project_remove_folder: 'group_folder_remove',
  project_remove_device: 'group_folder_remove with device',
  group_device_remove: 'group_folder_remove with device',
  project_restore_device: 'group_folder_add with device',
  group_device_restore: 'group_folder_add with device',
  session_list_tabs: 'js: cua.getState() lists the tabs',
  session_close_tab: 'js: (await cua.getTab(link)).close()',
  app_check: 'open the App with session_open_in_tab, then js: await cua.getState(). A card: html_preview with card',
  widget_get: 'message_history: a card is a message with its App, view and data, and a message that cites cards has them in cards',
  workspace__create: 'file_put with file_path (a file you wrote on this computer; its name is its format)',
}

/** The refusal for a retired name, or null. */
function retiredToolRefusal(name: string): string | null {
  const now = RETIRED_TOOLS[name] ?? (name.includes('__') ? JS_APPS[name.split('__')[0]!] : undefined)
  return now ? `${name} was retired: use ${now}` : null
}

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>

/** 目录里的一项。`name` 只是查找键,怎么执行归 `run`:别的来源(扩展)带着自己的路由接进来。 */
export interface CatalogTool {
  name: string
  description: string
  inputSchema: Tool['inputSchema']
  annotations?: ToolAnnotations
  /** false:会话自己的工具列表里已经有它,不带 name 的 catalog_list 不列;带 name 时照列、行上标 native;按名 describe / call 仍然找得到(harness 改写或藏起原生名时的兜底)。 */
  listed?: false
  run(args: unknown, extra: Extra): Promise<CallToolResult>
}

/**
 * The catalog's tools from elsewhere than this server (the installed Apps'). With `name`, only that tool is wanted: a source
 * skips what cannot hold it, so a lookup never waits on a program that does not give the name (10-19: every catalog call
 * waited on one App's program that never started).
 */
type CatalogSource = (name?: string) => CatalogTool[] | Promise<CatalogTool[]>
/** The Agent Skills of the Apps whose tools the catalog holds (#6387): listed with them, so an App installed after the session opened brings its skill the way it brings its tools. */
type CatalogSkills = () => ExtensionSkill[] | Promise<ExtensionSkill[]>
/** #6634 问题 16 What the catalog leaves out right now and why, one line each; read after the source, when a name is missing. */
type CatalogLeftOut = () => string[] | Promise<string[]>

/**
 * 这台 server 上注册了、但没列出来的工具。执行走它注册时的那个回调、先过它注册时的 schema ——
 * 与 SDK 处理原生 tools/call 是同一段代码,grant、toolScope、分叉拒绝也就是同一套。
 */
function unlistedTools(server: McpServer, listedTools = GUGU_LISTED_TOOLS): CatalogTool[] {
  const registered = (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools
  return Object.entries(registered)
    .filter(([name, tool]) => !listedTools.has(name) && tool.enabled)
    .map(([name, tool]) => ({
      ...(advertisedTool(name, tool) as Pick<Tool, 'name' | 'description' | 'inputSchema'> & { description: string }),
      run: async (args, extra) => {
        const schema = tool.inputSchema as z.ZodType
        const parsed = await schema.safeParseAsync(args)
        if (!parsed.success) {
          const detail = parsed.error.issues.map((issue) =>
            selfNamedArgumentHint(args, issue.path) ?? `${issue.path.join('.') || '(root)'}: ${issue.message}`,
          ).join('; ')
          return { content: [{ type: 'text', text: `Input validation error: Invalid arguments for tool ${name}: ${detail}. Its inputSchema: ${JSON.stringify(advertisedTool(name, tool).inputSchema)}` }], isError: true }
        }
        return (tool.handler as (args: unknown, extra: Extra) => Promise<CallToolResult>)(parsed.data, extra)
      },
    }))
}

/** #7509:只解释校验失败的同名标量包装,不改参数、不重试。合法的对象参数照常通过。 */
function selfNamedArgumentHint(args: unknown, path: PropertyKey[]): string | null {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return null
  const key = path[0]
  if (path.length !== 1 || typeof key !== 'string') return null
  const value = (args as Record<string, unknown>)[key]
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const inner = value as Record<string, unknown>
  if (Object.keys(inner).length !== 1 || !Object.hasOwn(inner, key)) return null
  if (inner[key] !== null && typeof inner[key] === 'object') return null
  return `${key} 多套了一层同名对象：应写成 ${JSON.stringify({ [key]: inner[key] })}，不要写 ${JSON.stringify({ [key]: value })}`
}

/**
 * 咕咕自己原生列出的工具(catalog_* 本身除外),只给按关键词搜的 catalog_list 用:行上标 native,describe / call 照旧不收。
 * #7317 实测:让 agent「用我的电脑计算器按 6+6+6+6+6」,它在目录里搜 computer、screen、mouse、mac,一次也没碰到
 * 早就在它工具列表里的 device_actions,于是自己写 osascript、或把浏览器的鼠标当成电脑控制。
 */
function ownListedTools(server: McpServer, lists: (name: string) => boolean): Array<{ name: string; description: string; inputSchema: Tool['inputSchema'] }> {
  const registered = (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools
  return Object.entries(registered)
    .filter(([name]) => lists(name) && !name.startsWith('catalog_'))
    .map(([name, tool]) => advertisedTool(name, tool) as { name: string; description: string; inputSchema: Tool['inputSchema'] })
}

// #7335 目录按关键词搜:名字子串搜不到「create app」「创建 App」这类问法(实测 0 条),而 app_* 已退回目录。
// 词拆开、不分大小写,在工具名 + 完整描述(App 的 skill:名字 + App id + 描述)里找;只回命中词数最多的那一档,
// 所以 "send a file" 不会因为一个 a 把整个目录带出来;按完整工具名查,命中的仍是那一个工具。
// 10-19 打分规则挪进 shared(query-score.ts),中文按最长一段记分 —— app_search 与 App 页的搜索用同一份。
const CATALOG_SEARCH_DESCRIPTION = 'Keywords, matched in tool names and descriptions; the best matches come back.'

// 「名字从哪来」只在 catalog_call 上写一次(P5)。
const TOOL_NAME_DESCRIPTION = 'As catalog_list prints it.'
const toolNameSchema = z.string().min(1)
// harness 的 XML/JSON 桥常把对象参数序列化成字符串,在 schema 边界收下这种形状(同 to_user_ids)。
const toolArgsSchema = z.preprocess(
  (value) => (typeof value === 'string' ? JSON.parse(value) : value),
  z.record(z.string(), z.unknown()).optional(),
).describe('As catalog_list shows.')

/**
 * Both halves of what the catalog holds (D-04 咕咕's less-used tools, D-02 / D-10 the installed Apps'): see product-platform-prompt.ts.
 * 咕咕's half is named by the families of the tools this server registered and does not list (`expert_*`, `topic_*`…), read
 * off the server, never written by hand: a hand-written list missed experts when they were added (gugu-dev#2265).
 */
const catalogListDescription = (families: readonly string[]) =>
  `Tools not in your tool list — installed Apps' and {${families.join(',')}}_* — each row: signature (? = optional) and what it does. A family row stands for several tools: give it as name (group_) for their rows; an exact tool name as name gives its full definition. A skill line names a SKILL.md to read when your task matches.`
const CATALOG_CALL_DESCRIPTION = 'Run a catalog_list tool by name, with the same checks and results as a listed one; wrong arguments come back with its definition.'

const familyOf = (name: string) => name.split('_')[0]!
/** The families (`expert` of `expert_list`) of this server's tools that only the catalog holds, in name order. */
function catalogFamilies(server: McpServer, listedTools: ReadonlySet<string>): string[] {
  return [...new Set(unlistedTools(server, listedTools).map((tool) => familyOf(tool.name)))].sort()
}

const text = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
/**
 * A short enum as a row writes it (`crawl|map`): up to 4 values, 30 characters in all, none holding a character the
 * row's own syntax uses. 全能搜索 A/B 10-19: with only `mode?` an agent guessed `text` first, every time.
 */
const shortEnum = (property: unknown): string | null => {
  const values = (property as { enum?: unknown } | undefined)?.enum
  if (!Array.isArray(values) || values.length === 0 || values.length > 4) return null
  if (!values.every((value) => typeof value === 'string' && value && !/[|,)\s]/.test(value))) return null
  const written = values.join('|')
  return written.length <= 30 ? written : null
}

/**
 * A row's parameters, required ones first: `widget_send(chat_id, app, view, text, height?)`, a short enum written out
 * (`mode?: crawl|map`). L5 S1 rerun: two of 29 calls were the then catalog_describe, made only to learn the argument names before catalog_call.
 */
const callOf = (name: string, schema: Tool['inputSchema']): string => {
  const required = new Set(schema.required ?? [])
  const properties = (schema.properties ?? {}) as Record<string, unknown>
  const keys = Object.keys(properties)
  const param = (key: string, optional: boolean) => {
    const property = properties[key] as { type?: string; items?: { type?: string } } | undefined
    const values = property?.type === 'array' ? `${property.items?.type ?? 'unknown'}[]` : shortEnum(property)
    return `${key}${optional ? '?' : ''}${values ? `: ${values}` : ''}`
  }
  const params = [...keys.filter((key) => required.has(key)).map((key) => param(key, false)), ...keys.filter((key) => !required.has(key)).map((key) => param(key, true))]
  return `${name}(${params.join(', ')})`
}

/**
 * Register last: catalog_list's description names the families of the tools registered before it.
 * `listedTools` says which tools are this server's own rather than the catalog's; `lists` says which of them tools/list
 * serves right now (serveToolsList's own predicate), so a tool this session cannot use is not called native here either.
 */
export function registerGuguCatalogTools(server: McpServer, source: CatalogSource, leftOut?: CatalogLeftOut, skills?: CatalogSkills,
  listedTools: ReadonlySet<string> = GUGU_LISTED_TOOLS,
  lists: (name: string) => boolean = (name) => listedTools.has(name)
    && (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools[name]?.enabled === true): void {
  const descriptions = { catalog_list: catalogListDescription(catalogFamilies(server, listedTools)), catalog_call: CATALOG_CALL_DESCRIPTION }
  for (const [name, description] of Object.entries(descriptions)) assertMcpToolDescriptionWithinBudget(name, description)
  const lookup = async (name: string) =>
    unlistedTools(server, listedTools).find((tool) => tool.name === name) ?? (await source(name)).find((tool) => tool.name === name)
  const find = async (name: string): Promise<CatalogTool> => {
    const entry = await lookup(name)
    // #6634 问题 14 W-21: Claude, having installed through catalog_call, sent catalog_list and catalog_call through it too.
    if (!entry && lists(name)) throw new Error(`${name} is one of your own tools, not a catalog entry: call it directly`)
    const retired = entry ? null : retiredToolRefusal(name)
    if (retired) throw new Error(retired)
    if (!entry) {
      // #6634 问题 16 W-21: a program whose tools/list failed was simply absent; the agent guessed names for minutes.
      // An extension the person revoked or turned off was absent the same way, and an agent went and ran its program by hand.
      const missing = leftOut ? await leftOut() : []
      throw new Error(`no tool named ${name} in the catalog; catalog_list shows what is there`
        + (missing.length > 0 ? `. Left out of the catalog right now: ${missing.join('; ')}` : ''))
    }
    return entry
  }
  server.registerTool(
    'catalog_list',
    { description: descriptions.catalog_list, inputSchema: z.object({ ...listWindowShape, name: z.string().optional().describe(CATALOG_SEARCH_DESCRIPTION) }).strict() },
    async (args) => {
      // An exact catalog tool name gives that tool's full definition: what to pass, without another round trip. Asked
      // before any listing, and of the one source holding the name, so an App that never answers holds nothing else up.
      const wanted = args.name?.trim()
      if (wanted && /^[\w-]+$/.test(wanted)) {
        const exact = await lookup(wanted)
        if (exact) return text({ name: exact.name, description: exact.description, inputSchema: exact.inputSchema, ...(exact.annotations ? { annotations: exact.annotations } : {}) })
        const retired = retiredToolRefusal(wanted)
        if (retired) throw new Error(retired)
      }
      const ownTools = unlistedTools(server, listedTools)
      const toolRow = (tool: Pick<CatalogTool, 'name' | 'description' | 'inputSchema' | 'listed'>) =>
        ({ call: callOf(tool.name, tool.inputSchema), about: firstSentence(tool.description), ...(tool.listed === false ? { native: true } : {}) })
      // A family as its row writes it (`group_`) is an address, as a whole tool name is: exactly its tools, the number the row says.
      const family = ownTools.filter((tool) => `${familyOf(tool.name)}_` === wanted)
      if (family.length > 0) return text(windowList(family.map(toolRow), { ...args, name: undefined }, { namesOf: () => [], catalog: true }))
      // A row is `{ call, about }`: `call` already starts with the name (上下文工程第一批 P6 dropped the `name` copy, −11% per listing).
      // A name search also finds the tools already in the session's own list: an agent that looked an App up by name, got nothing and hand-wrote its files (小修汇总 3).
      const searched = Boolean(wanted)
      // An App's skill comes before the tools: what to read before calling them (an App given after the session opened).
      const skillEntries = (skills ? await skills() : []).map((skill) => ({
        row: { skill: skill.name, app: skill.extensionId, about: firstSentence(skill.description), read: join(skill.dir, 'SKILL.md') },
        text: `${skill.name} ${skill.extensionId} ${skill.description}`,
      }))
      const appTools = await source()
      if (!searched) {
        // Without a name: what the installed Apps bring, whole and first (5 of 65 rows, at both ends, before), then 咕咕's own,
        // a row a family. A family of one is that tool's row.
        const words = toolFamilyWords(server)
        const families = Map.groupBy(ownTools, (tool) => familyOf(tool.name))
        const rows = [
          ...skillEntries.map(({ row }) => row),
          ...appTools.filter((tool) => tool.listed !== false).map(toolRow),
          ...[...families].map(([name, tools]) => tools.length === 1 ? toolRow(tools[0]!) : { family: `${name}_`, tools: tools.length, about: words[name] }),
        ]
        return text(windowList(rows, args, { namesOf: () => [], catalog: true }))
      }
      // …and so do 咕咕's own listed tools (#7317).
      const own = ownListedTools(server, lists).map(tool => ({ ...tool, listed: false as const }))
      // Index words people use for the native js tool. Keep these out of tools/list and the returned row.
      const toolEntries = [...ownTools, ...appTools, ...own].map((tool) => {
        const aliases = tool.name === 'js' ? ' 浏览器 网页 电脑控制 操作电脑 桌面应用 截图 点击 鼠标 键盘' : ''
        return { row: toolRow(tool), text: `${tool.name} ${tool.description}${aliases}` }
      })
      // The two former App tool families now share js. On a tie for their names,
      // show the native entry before incidental mentions (e.g. filling a password in a browser).
      const key = queryWords(wanted).join('-')
      if (key === 'js' || key === 'cua' || Object.hasOwn(JS_APPS, key) || Object.hasOwn(JS_APPS, `${key}-use`)) {
        const index = toolEntries.findIndex(({ row }) => row.native && row.call.startsWith('js('))
        if (index > 0) toolEntries.unshift(...toolEntries.splice(index, 1))
      }
      type Row = (typeof skillEntries)[number]['row'] | (typeof toolEntries)[number]['row']
      const rows = bestKeywordMatches<Row>([...skillEntries, ...toolEntries], args.name)
      return text(windowList(rows, { ...args, name: undefined }, { namesOf: () => [], catalog: true }))
    },
  )
  server.registerTool(
    'catalog_call',
    { description: descriptions.catalog_call, inputSchema: z.object({ tool: toolNameSchema.describe(TOOL_NAME_DESCRIPTION), args: toolArgsSchema }).strict() },
    async ({ tool, args }, extra) => {
      const entry = await find(tool)
      // Claude, fresh from a skill's `catalog_call({ tool, args: { … } })` example, put the arguments in a second `args`
      // (once with `tool` beside it): the program then answered about a field it was missing, not about the wrapping.
      const inner = args?.args
      if (inner && typeof inner === 'object' && !Object.hasOwn(entry.inputSchema.properties ?? {}, 'args')) {
        return { content: [{ type: 'text', text: `${tool}'s arguments came wrapped in a second args: put them straight in args — catalog_call({ tool: "${tool}", args: { … } })` }], isError: true }
      }
      return entry.run(args ?? {}, extra)
    },
  )
}
