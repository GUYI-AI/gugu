import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Progress, type ServerNotification, type ServerRequest, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type { AcpMcpServer } from './acp-engine-utils'
import { appServerName, type AppSessionMcp } from './app-session-mcp'
import { sessionSandbox } from './foundation/session-sandbox'
import { admitSandboxedTool } from './permissions/sandboxed-tools'
import { sessionpageSessionOfGrantKey } from './stable-mcp-persistence'
import { GuguMcpHost, type GuguMcpHostPersistence } from './gugu-mcp-host'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import type { CatalogTool } from './mcp/gugu-catalog-tools'
import type { AppSearchHit } from './mcp/gugu-app-search-tool'
import type { AccountApp } from './session/main/core/apps/account-apps-sync'
import { JS_APPS } from '@shared/extensions/js-apps'
import type { CloudMarketEntry } from '@shared/extensions/market'
import { claimedSuffixes, extensionTabKind, type ExtensionManifest } from '@shared/extensions/manifest'
import {
  agentAddress,
  agentToolsOf,
  callerMeta,
  compatRefusal,
  declaredPermissions,
  handedAs,
  programFailureReason,
  toolVisibleTo,
  withAppProgramAccess,
  type Caller,
  type CallerSessionContext,
  type AppProgram,
  type AppPrograms,
} from './sessionpage/host-api/apps'
import { anySignal } from '@gugu/core/shared/anySignal'

/**
 * #6615 A shared program has one stable-name entry, address and bearer per session. An upgrade reaches running sessions
 * on their next call, which rechecks permissions. Only gateway-written caller _meta reaches the program.
 * Tools without MCP Apps `model` visibility are neither listed nor callable by agents.
 */
interface AppGatewayContext {
  ownerUserId: string
  subjectId: string
  /** The session this entry belongs to (its grant key): whose App scope it answers by (D-30). */
  session: string
  /** The session's id — the `agentId` the extension's pages see in `listAgents`. */
  agentId: string | undefined
  /** Which program this entry is for; the version is looked up on every call. */
  program: AppProgram
}

export type AppGatewayHost = GuguMcpHost<AppGatewayContext>

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>

/** What the gateway reads besides the programs: where the calling session works. */
interface GatewayReaders {
  sessionContext?: CallerSessionContext
}

const refused = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true })

/**
 * D-30 (主人 10-06「肯定是能选的啊」): read the owner's choices for this machine and its chats on every list and call.
 * Sessions without a recorded scope still see all Apps, as before the owner makes a choice.
 */
const scopes = new Map<string, (appId: string) => Promise<boolean>>()
export function setSessionAppScope(session: string, inScope: (appId: string) => Promise<boolean>): void {
  scopes.set(session, inScope)
}
/** Its session is gone (main revokes its grant then): the scope goes too, or the table only grows. */
export function forgetSessionAppScope(session: string): void {
  scopes.delete(session)
}
export async function inScopeOf(session: string, appId: string): Promise<boolean> {
  const inScope = scopes.get(session)
  return inScope ? inScope(appId) : true
}

/**
 * Resolve App-wide refusal before checking this session's scope. Native tools, catalog, search and skills share this rule.
 * `forJs`: `js` itself reaches an App whose tools agents no longer call (JS_APPS).
 */
type AppAccess = { ok: true } | { ok: false; state: 'refused' | 'not_given'; next: string }
export async function appAccess(programs: Pick<AppPrograms, 'agentToolsRefusal'>, session: string | undefined, appId: string, forJs = false): Promise<AppAccess> {
  if (!forJs && JS_APPS[appId]) return { ok: false, state: 'refused', next: `use ${JS_APPS[appId]}` }
  const refusal = programs.agentToolsRefusal(appId)
  if (refusal) return { ok: false, state: 'refused', next: refusal }
  if (session && !(await inScopeOf(session, appId))) return { ok: false, state: 'not_given', next: NOT_GIVEN([appId]) }
  return { ok: true }
}
/** Said once for all the Apps left out so (A-B 10-06: one sentence per App ran three times over). */
export const NOT_GIVEN = (appIds: readonly string[]) =>
  `${appIds.length === 1 ? `App ${appIds[0]} is` : `Apps ${appIds.join(', ')} are`} not given to this agent: ` +
  "its owner picks which agents get an App's tools (the App's row in Apps (「市场」 in Chinese)), and once it is given they are here at the next call"

/** Said on the row of an App the person switched off: who switches it back on, and where — words the agent can pass on as they are. */
export const SWITCHED_OFF = (name: string) =>
  `Switched off on this computer. You cannot switch it on: ask your owner to open Apps (「市场」 in Chinese) in 咕咕, open ${name} there and press 「启用」 (Turn on); ` +
  'once it is on, app_search finds it on and catalog_list lists what it gives you'

/** An installed App as the catalog reads it (main: the App contributions): what an agent's app_search says about it. */
interface CatalogInstalledApp {
  manifest: ExtensionManifest
  enabled: boolean
  /** It brings agents tools or a skill: only then can it be refused to them. */
  givesAgents: boolean
}

/** What an App that is on gives the agent, and where it is: its tools and skill in the catalog, its tabs by tab_kind. */
function onApp(app: CatalogInstalledApp): Pick<AppSearchHit, 'state' | 'next' | 'tabs' | 'widgetViews'> {
  const { id, contributes } = app.manifest
  const widgetViews = contributes.tabs.flatMap(tab => tab.widget ? [{ view: tab.name, height: tab.widget.height }] : [])
  return {
    state: 'on',
    next: (app.givesAgents && !JS_APPS[id]
      ? `catalog_list { name: "${id}" } lists its tools and skill`
      : 'It gives agents no tools: open one of its tabs with session_open_in_tab { app_tab }') +
      // 5-minute game rounds 2-3 (10-29): 「on」 was read as 「in this chat」 for a chat App made in another chat; A/B r02: told
      // only what the call does, the agent asked first — a person asking for it in a chat is the go-ahead.
      (contributes.tabs.some((tab) => claimedSuffixes(tab, 'chat').length > 0)
        ? `. Asked for in a chat that has no file of it yet, call app_install { app: "${id}", chat_id: <that chat>, data } now, without asking first — the request is the go-ahead; it adds the data file and posts the card`
        : '') +
      '. For a feature its tools or tabs do not provide, read guide_read apps/publish/fork and ask "Shall I fork a version?" before making changes or building a workaround.',
    tabs: contributes.tabs.map((tab) => extensionTabKind(id, tab.name)),
    ...(widgetViews.length ? { widgetViews } : {}),
  }
}

/** A market App not installed here, as its app_search row: how to install it, or why this computer cannot. */
function marketApp(entry: CloudMarketEntry & { firstPublishedAt: string }): AppSearchHit {
  const { id } = entry.manifest
  const asks = declaredPermissions(entry.manifest)
  return {
    manifest: entry.manifest,
    version: entry.version,
    publishedAt: entry.publishedAt,
    firstPublishedAt: entry.firstPublishedAt,
    state: 'market',
    next: entry.compat
      ? `Not installed, and this computer cannot install it: ${compatRefusal(id, entry.version, entry.compat)}`
      : `Not installed. To use it here for a group or topic, catalog_call app_install { market: "${id}", approval_chat_id: <that chat> }. Else use { market: "${id}" }. ` +
        (asks.length > 0 ? `The call itself asks your owner to confirm ${asks.join(', ')}.` : 'No declared permissions.'),
  }
}

/** An App of the person's account that this computer does not have, as its app_search row: installing it asks nothing. */
function accountApp({ appId, record }: AccountApp, offered: CloudMarketEntry | undefined): AppSearchHit {
  const { code, permissions } = record
  return {
    // The market's manifest when it carries the App; else what the account keeps of it, enough to find and name it.
    manifest: offered?.manifest ?? {
      id: appId, name: code.name ?? appId, ...(code.subtitle ? { subtitle: code.subtitle } : {}), version: code.version,
      permissions, contributes: { tabs: [] },
    } as unknown as ExtensionManifest,
    version: code.version,
    state: 'account',
    next: `In your owner's account, not installed on this computer: catalog_call app_install { app: "${appId}" } installs it here with nothing to approve.`,
  }
}

/**
 * One call into a program, native or through the catalog: permissions read now, the caller stamped, handed files
 * checked as the caller, progress passed back.
 */
async function callProgram(programs: AppPrograms, program: AppProgram, caller: Caller, name: string,
  args: Record<string, unknown> | undefined, extra: Extra, parent: AbortSignal, readers: GatewayReaders): Promise<CallToolResult> {
  return withAppProgramAccess(program.extensionId, parent, async (signal) => {
    const refusal = programs.agentToolsRefusal(program.extensionId)
    if (refusal) return refused(refusal)
    const tool = (await programs.tools(program)).find((candidate) => candidate.name === name)
    if (tool && !toolVisibleTo(tool, 'model')) return refused(`tool ${name} is for the App's own pages only`)
    let given: Awaited<ReturnType<typeof handedAs>>
    try {
      given = await handedAs(programs, agentAddress(caller.agentUserId)?.slice('user:'.length), tool, name, args)
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error))
    }
    const progressToken = extra._meta?.progressToken
    const onprogress = progressToken === undefined ? undefined : (progress: Progress) =>
      void extra.sendNotification({ method: 'notifications/progress', params: { ...progress, progressToken } })
    const _meta = await callerMeta(caller, readers.sessionContext)
    signal.throwIfAborted()
    return programs.call(program, { name, arguments: given.args, _meta }, {
      signal, onprogress, agent: agentAddress(caller.agentUserId)?.slice('user:'.length), handed: given.handed, handedChats: given.handedChats,
      ...(typeof _meta['gugu/sessionId'] === 'string' ? { sessionId: _meta['gugu/sessionId'] } : {}),
    })
  }, caller.agentId)
}

/** The skills of the Apps this session reaches now (`appAccess`), asked in their order. */
async function skillsReached(deps: { programs: () => AppPrograms; skills?: () => readonly ExtensionSkill[] }, session: string): Promise<ExtensionSkill[]> {
  const programs = deps.programs()
  const found: ExtensionSkill[] = []
  for (const skill of deps.skills?.() ?? []) {
    if ((await appAccess(programs, session, skill.extensionId)).ok) found.push(skill)
  }
  return found
}

/**
 * The installed Apps' rows with the market's dates, then the account's Apps and the market's not installed here; a market
 * or account not reached is said, never dropped.
 */
async function withMarketApps(deps: {
  market: () => Promise<readonly (CloudMarketEntry & { firstPublishedAt: string })[]>
  account?: () => Promise<readonly AccountApp[]>
}, installed: readonly CatalogInstalledApp[], apps: AppSearchHit[]): Promise<{ apps: AppSearchHit[]; market?: string; account?: string }> {
  const notReached = (error: unknown) => `not reached (${error instanceof Error ? error.message : String(error)})`
  const [market, account] = await Promise.allSettled([deps.market(), deps.account?.() ?? Promise.resolve([])])
  const offers = market.status === 'fulfilled' ? market.value : []
  const own = account.status === 'fulfilled' ? account.value : []
  // An installed App the market carries sorts by the market's dates too (newest / updated).
  const dated = new Map(offers.map((entry) => [entry.manifest.id, { publishedAt: entry.publishedAt, firstPublishedAt: entry.firstPublishedAt }]))
  const here = new Set([...installed.map((app) => app.manifest.id), ...own.map((app) => app.appId)])
  return {
    apps: [
      ...apps.map((app) => ({ ...app, ...dated.get(app.manifest.id) })),
      ...own.map((app) => ({ ...accountApp(app, offers.find((entry) => entry.manifest.id === app.appId)), ...dated.get(app.appId) })),
      ...offers.filter((entry) => !entry.deprecated && !here.has(entry.manifest.id)).map(marketApp),
    ],
    ...(market.status === 'rejected' ? { market: `${notReached(market.reason)}; the market's Apps were not searched` } : {}),
    ...(account.status === 'rejected' ? { account: `${notReached(account.reason)}; your owner's other computers' Apps were not searched` } : {}),
  }
}

/**
 * Extension tools a session reaches through catalog_* (D-10): every allowed extension, under the names native
 * entries use, at the version installed now. Read live, so an extension installed or upgraded mid-session is
 * there at once. An extension the session lists natively is callable here too, but not listed.
 */
export function createAppCatalog(deps: {
  programs: () => AppPrograms
  onProblem: (message: string) => void
  sessionContext?: CallerSessionContext
  /** The skills installed Apps bring now (#6387), read at every listing like the programs. */
  skills?: () => readonly ExtensionSkill[]
  /** Every App installed now, those that give agents nothing and those switched off too. */
  apps: () => readonly CatalogInstalledApp[]
  /** The market's Apps, from the index in hand (main: `cloudExtensionMarket().entries()`). */
  market: () => Promise<readonly (CloudMarketEntry & { firstPublishedAt: string })[]>
  /** The account's Apps this computer does not have. */
  account?: () => Promise<readonly AccountApp[]>
}) {
  const native = new Map<string, Set<string>>()
  /** #6634 问题 16 Why each program whose tools/list failed at its last listing is not in the catalog; gone once it lists. */
  const leftOut = new Map<string, { program: AppProgram; reason: string }>()
  /** Cache the list by version and record failures or absent agent tools with the program’s instructions.
   * On 10-19 全能搜索 used to vanish when it had no search key, leaving the agent no reason. */
  const listProgram = async (programs: AppPrograms, program: AppProgram): Promise<Tool[]> => {
    const key = `${program.extensionId}/${program.server}`
    const itSays = () => {
      const said = programs.instructions(program)
      return said ? `; it says: ${said}` : ''
    }
    return programs.tools(program).then((list) => {
      if (list.some((tool) => toolVisibleTo(tool, 'model'))) leftOut.delete(key)
      else leftOut.set(key, { program, reason: `gives agents no tools right now${itSays() || "; its page in Apps (「市场」 in Chinese) shows how it is set up"}` })
      return list
    }, (error: unknown) => {
      leftOut.set(key, { program, reason: programFailureReason(program, error) + itSays() })
      deps.onProblem(`extension ${program.extensionId}: program ${program.server} left out of the catalog: ${(error as Error).message}`)
      return []
    })
  }
  /**
   * Programs listed side by side, as agents call their tools (`<App id>__<tool>`, 摩擦单 F119); a name two programs of
   * one App give is left out, naming both. What a listing and an App's state both read.
   */
  const listPrograms = async (programs: AppPrograms, asked: readonly AppProgram[]) => {
    const listed = await Promise.all(asked.map(async (program) => ({ program, tools: await listProgram(programs, program) })))
    const given = agentToolsOf(listed)
    for (const { programs: givers, why } of given.clashes) {
      for (const program of givers) leftOut.set(`${program.extensionId}/${program.server}`, { program, reason: why })
      deps.onProblem(`extension ${givers[0]!.extensionId}: ${why}`)
    }
    return given.tools
  }
  return {
    /** A session (re)starts: the extensions it lists natively now. */
    listedNatively(session: string, appIds: readonly string[]): void {
      native.set(session, new Set(appIds))
    },
    /**
     * The skills of the Apps this session reaches now, by the same rule as their tools: an App that may give tools and
     * is given to this agent (D-30). An App installed after the session opened is found here, its skill with its tools.
     * Every one is listed, also those the opening already gave: a resumed session is not given its platform block again.
     */
    async skills(session: string): Promise<ExtensionSkill[]> {
      return await skillsReached(deps, session)
    },
    /**
     * Every installed App with what this session can do with it now, read like the programs: off (the person's switch),
     * refused agents (its permissions, a broken configuration), not given to this agent (D-30), a program that does not
     * list or gives agents nothing, or on. `withMarket` adds the account's and the market's Apps not installed here; one not
     * reached is said, never dropped. An App's programs are asked here (side by side), so its state never waits on a listing before it.
     */
    async apps(session: string | undefined, withMarket: boolean): Promise<{ apps: AppSearchHit[]; market?: string; account?: string }> {
      const programs = deps.programs()
      const installed = deps.apps()
      const stateOf = async (app: CatalogInstalledApp): Promise<Pick<AppSearchHit, 'state' | 'next' | 'tabs'>> => {
        const id = app.manifest.id
        if (!app.enabled) return { state: 'off', next: SWITCHED_OFF(app.manifest.name) }
        if (!app.givesAgents) return onApp(app)
        const access = await appAccess(programs, session, id, true)
        if (!access.ok) return { state: access.state === 'refused' ? 'unavailable' : 'not_given', next: access.next }
        const own = programs.installed().filter((program) => program.extensionId === id)
        await listPrograms(programs, own)
        const failed = own.flatMap((program) => {
          const left = leftOut.get(`${program.extensionId}/${program.server}`)
          return left ? [`program ${program.server}: ${left.reason}`] : []
        })
        return failed.length > 0 ? { state: 'unavailable', next: failed.join('; ') } : onApp(app)
      }
      const apps: AppSearchHit[] = await Promise.all(installed.map(async (app) => ({ manifest: app.manifest, version: app.manifest.version, ...(await stateOf(app)) })))
      if (!withMarket) return { apps }
      return await withMarketApps(deps, installed, apps)
    },
    /**
     * `agentId` is the calling session here, `agentUserId` its agent's gugu id (`_meta['gugu/agent']`). The programs start
     * side by side, so one slow to answer delays the listing by its own wait, not by every one's in turn; with `name`, only
     * the App that name belongs to (`<App id>__<tool>`) is asked. `forJs`: as in `appAccess`.
     */
    async tools(session: string, agentId: string | undefined, agentUserId?: string, name?: string, forJs?: boolean): Promise<CatalogTool[]> {
      const programs = deps.programs()
      const candidates = programs.installed().filter((program) => !name || name.startsWith(`${program.extensionId}__`))
      const given = await Promise.all(candidates.map(async (program) => (await appAccess(programs, session, program.extensionId, forJs)).ok))
      const tools = await listPrograms(programs, candidates.filter((_, at) => given[at]))
      return tools.map(({ name, program, tool }) => ({
        name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
        ...(native.get(session)?.has(program.extensionId) ? { listed: false as const } : {}),
        run: (args, extra) => callProgram(programs, program, { agentId, agentUserId }, tool.name, args as Record<string, unknown>, extra, extra.signal, deps),
      }))
    },
  }
}

export function createAppGatewayHost(
  programs: () => AppPrograms,
  persistence?: GuguMcpHostPersistence,
  readers: GatewayReaders = {},
): AppGatewayHost {
  /** The installed version of this entry's program; undefined once the extension no longer ships it. */
  const installed = (entry: AppProgram) =>
    programs().installed().find((program) => program.extensionId === entry.extensionId && program.server === entry.server)
  return new GuguMcpHost<AppGatewayContext>(
    (getContext, grantSignal, trackRequest) => {
      const { program } = getContext()
      const server = new McpServer(
        { name: appServerName(program.extensionId, program.server), version: '0.1.0' },
        { capabilities: { tools: {} } },
      )
      server.server.setRequestHandler(ListToolsRequestSchema, (_request, extra) => {
        const { program: entry, session } = getContext()
        // A refused App's program is not started just to be listed; nor one not given to this agent (D-30).
        const tools = appAccess(programs(), session, entry.extensionId).then((access) => {
          const current = access.ok ? installed(entry) : undefined
          return current ? programs().tools(current) : []
        })
        return trackRequest(tools.then((list) => ({ tools: list.filter((tool) => toolVisibleTo(tool, 'model')) })), 'tools/list', extra.requestId)
      })
      server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        const { program: entry, agentId, subjectId, session } = getContext()
        const { name, arguments: args } = request.params
        const access = await appAccess(programs(), session, entry.extensionId)
        if (!access.ok) return refused(access.next)
        const current = installed(entry)
        if (!current) return refused(`App ${entry.extensionId} no longer ships program ${entry.server}`)
        return trackRequest(callProgram(programs(), current, { agentId, agentUserId: subjectId }, name, args, extra, anySignal([grantSignal, extra.signal]), readers), name, extra.requestId)
      })
      return server
    },
    (context) => ({
      ownerId: context.ownerUserId,
      subjectId: context.subjectId,
      toolScope: `extension:${context.program.extensionId}/${context.program.server}`,
    }),
    persistence,
    undefined,
    undefined,
    // The Apps listed up front do not pass the Gugu server's own check of a sandboxed session's calls.
    ({ program, session }, tool, args) => admitSandboxedTool(
      sessionSandbox(sessionpageSessionOfGrantKey(session) ?? ''), `${program.extensionId}__${tool}`, args),
  )
}

/** This session's gateway entries, one per program; a program that cannot be granted is left out, loudly. */
export async function buildAppGateway(
  host: AppGatewayHost,
  session: { grantKey: string; ownerUserId: string; subjectId: string; agentId?: string },
  programs: readonly AppProgram[],
  onProblem: (message: string) => void,
): Promise<Omit<AppSessionMcp, 'skills' | 'apps'>> {
  const servers: AcpMcpServer[] = []
  const origins: AppSessionMcp['origins'] = []
  if (programs.length > 0) await host.start()
  for (const program of programs) {
    const name = appServerName(program.extensionId, program.server)
    try {
      const { ownerUserId, subjectId, agentId } = session
      const grant = await host.grant(`${session.grantKey}:${name}`, { ownerUserId, subjectId, agentId, program, session: session.grantKey })
      const headers = [{ name: 'Authorization', value: `Bearer ${grant.capability}` }]
      // Same tier as a connected service: delivered by gugu, varies with what is installed. Only Apps the person chose
      // to list up front come here, so their tools go straight on the model's table (`alwaysLoad`), as a connected
      // service's do — never behind a harness's own deferral (codex code mode, 10-06).
      servers.push({ name, transport: 'http', url: grant.url, headers, alwaysLoad: true, owner: 'integration' })
      origins.push({ name, extensionId: program.extensionId })
    } catch (error) {
      onProblem(`extension ${program.extensionId}: program ${program.server} left out of the session: ${(error as Error).message}`)
    }
  }
  return { servers, origins }
}
