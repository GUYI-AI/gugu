import { uuidPrefixRange } from '../idPrefix.ts'
export { guguLinkScheme, tierSuffix } from './linkScheme.mjs'

export type LinkPlace = { chat: string } | { session: string }

/**
 * A place in a file, as the App that picked it names it: its own keys and values (`{ slide: '3', shape: '12' }`,
 * `{ range: 'R&D!A1' }`). App 引用 pill (155 10-15): gugu writes it into the link and reads it back — the App never
 * spells the link, nor escapes anything in it.
 */
export type FilePlace = Record<string, string>

/**
 * A file of a group's workspace, and where in it. `stamp`: the moment its content last changed as the reader read it
 * (`updated_at`), what a writer hands back to replace it (gugu-dev#1865); an opaque string, never a Date.
 */
export interface GroupFileLink {
  itemId: string
  stamp?: string
  at?: FilePlace
}

type FileLinkClassification =
  | { kind: 'workspace-file'; path: string; at?: FilePlace }
  | ({ kind: 'group-file' } & GroupFileLink)
  | { kind: 'external' }

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// The file, then anything after `?` and `#`: a link is read for what it names and the rest is let be (155 10-15 — a
// parser anchored on the whole link read every later addition as no link at all; dev to 0.2.54 did).
const GROUP_FILE_LINK = new RegExp(`^gugu-file://(${UUID})/?(?:\\?([^#]*))?(?:#(.*))?$`, 'is')

/**
 * A group file's link as it stands in text (a message, an App's words): it ends where markdown or prose would end it
 * — `groupFileLink` escapes all of these inside one. What it found is read by `parseGroupFileLink`.
 */
export const FILE_LINK_IN_TEXT = /gugu-file:\/\/[^\s()[\]<>"'`]+/gi

/**
 * `gugu-file://<itemId>[?stamp=<updated_at>][#<place>]` — a file of a group's (or a topic's) workspace, as the MCP tools and
 * `gugu.dispatch` write it (摩擦单 F10). Its id is unique, and which chat it is in is read from it when it opens (F112 — a chat
 * id in the link was one more thing an agent had to copy, and got wrong). `#` is what an App reference adds: the place in
 * the file (`k=v&k=v`). A query parameter it does not know (an old link's `v=`) is let be: the link names the file as it
 * is now. The one reading of it: a chat link, `session_open_in_tab`, a pill, anywhere else.
 */
export function parseGroupFileLink(href: string): GroupFileLink | null {
  const match = GROUP_FILE_LINK.exec(href.trim())
  if (!match) return null
  const stampText = /(?:^|&)stamp=([^&]+)(?:&|$)/.exec(match[2] ?? '')?.[1]
  let stamp: string | undefined
  try { stamp = stampText === undefined ? undefined : decodeURIComponent(stampText) } catch { stamp = undefined }
  const at = match[3] === undefined ? null : placeOf(match[3])
  return {
    itemId: match[1]!.toLowerCase(),
    ...(stamp ? { stamp } : {}),
    ...(at && Object.keys(at).length > 0 ? { at } : {}),
  }
}

/**
 * The place out of a link's `#…`: `k=v&k=v`, each key and value decoded once — what `groupFileLink` escaped; a chat
 * bubble's href arrives percent-encoded by the renderer (its Chinese too), a transcript's as written: both read the same.
 */
function placeOf(fragment: string): FilePlace {
  // No prototype: a key the App named `__proto__` comes back its own, as the App named it (复核 48fb0bde).
  const place: FilePlace = Object.create(null) as FilePlace
  for (const pair of fragment.split('&')) {
    if (!pair) continue
    const cut = pair.indexOf('=')
    const key = decoded(cut < 0 ? pair : pair.slice(0, cut))
    if (key) place[key] = cut < 0 ? '' : decoded(pair.slice(cut + 1))
  }
  return place
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    // Written by hand with a bare '%': as it stands, rather than lost.
    return part
  }
}

// What may not stand bare in a key or a value: the place's own `&`, `=`; `%` (it would decode); `;` (after an `&` it
// would read as an entity, `&lt;`); `#`; `+` (a form decoder — URLSearchParams — reads it as a space); and what breaks a
// markdown link or a pill around it — whitespace, control characters, brackets, a double quote, a backtick, a bar. `:`,
// `!`, `'`, `,` and any language's letters stay as written, so an agent reads `#slide=3&shape=12` / `#range=销售!B2:D4` /
// `#range=R%26D!A1` near as it is.
// eslint-disable-next-line no-control-regex -- control characters are exactly what may not stand in a link
const NOT_BARE = /[&=%;#+\s<>\\()[\]{}"`|\u0000-\u001f\u007f]/g
/** As `%XX`: encodeURIComponent leaves `(` and `)` as they are, and a bare one ends a markdown link. */
const escaped = (c: string) => (c === '(' || c === ')' ? `%${c.charCodeAt(0).toString(16).toUpperCase()}` : encodeURIComponent(c))
const part = (text: string) => text.replace(NOT_BARE, escaped).replace(/'/g, '%27')

/**
 * The one way gugu writes such a link — the place's keys and values escaped one by one, in the App's order, so whatever
 * the App named comes back to it as it was (`parseGroupFileLink`).
 */
export function groupFileLink(
  itemId: string,
  place: { stamp?: string | null; at?: Readonly<Record<string, string | number>> | null } = {},
): string {
  const pairs = Object.entries(place.at ?? {}).map(([key, value]) => `${part(key)}=${part(String(value))}`)
  return `gugu-file://${itemId}${place.stamp ? `?stamp=${encodeURIComponent(place.stamp)}` : ''}${pairs.length ? `#${pairs.join('&')}` : ''}`
}

const EXPLICIT_URL_SCHEME = /^[a-z][a-z\d+.-]*:/i

// 一个 ASCII 字母 + 冒号 + 路径分隔符是 Windows 盘符(`C:\…`/`C:/…`),不是 URL scheme ——
// 现实里的 scheme 都 ≥2 个字母。不先放行它,EXPLICIT_URL_SCHEME 会把 `C:` 当 scheme 吞掉,
// 于是 Windows 上最常见的绝对路径形态被分类成 external,默认导航又被 Electron 拦下,链接静默死掉。
const WINDOWS_DRIVE_PATH = /^[a-z]:[\\/]/i

// `/C:/x/a.svg` —— 盘符路径的 **URL 拼法**(`file:///C:/…` 去掉 `file://` 后剩下的那截,`classifyFileLink` 先去掉它)。agent 写
// Windows 路径时常这么写,因为 CommonMark 的 `<…>` 目的地里它比反斜杠省事。前导斜杠不是路径的
// 一部分:带着它去问文件系统,Windows 上没有任何一层能把它解释回 `C:\…`,于是链接点了没反应
// (#5902 实测:点一次只发出 statExternalFile,面板什么都不开、也不报错)。
// ⇒ 在这里还原成盘符路径 —— 这是 href 变成「一条本机路径」的**唯一**出口,下游全都按盘符路径工作。
const URL_STYLE_DRIVE_PATH = /^\/[a-z]:[\\/]/i

// A `file:` URL on this computer (`file:///…`, `file://localhost/…`, `file:/…`) names the same path as a link written
// without a scheme, and opens the same way. One naming another computer (`file://host/…`) is not a path here.
const LOCAL_FILE_URL = /^file:(?:\/\/(?:localhost)?(?=\/)|(?=\/[^/]))/i

// A working-copy link's `#…` is a place when it reads as one — `k=v&k=v` (what an App's reference writes, as a group
// file's link carries it) or a line, `L10` / `L10-L20` — and only then: a name with a `#` of its own (`issue#12.md`,
// `C#笔记.md`, a folder `a#k=v/`) stays the name. A name whose last `#…` does read as a place is linked with that `#` as `%23`.
const PLACE_FRAGMENT = /^[^&=#/\\]+=[^&#/\\]*(?:&[^&=#/\\]+=[^&#/\\]*)*$/
const LINE_FRAGMENT = /^L\d+(?:-L?\d+)?$/

function workspacePlace(href: string): { path: string; at?: FilePlace } {
  const cut = href.lastIndexOf('#')
  const fragment = href.slice(cut + 1)
  if (cut < 0 || !(PLACE_FRAGMENT.test(fragment) || LINE_FRAGMENT.test(fragment))) return { path: href }
  return { path: href.slice(0, cut), at: placeOf(fragment) }
}

/** Classify rendered hrefs before an external-link fallback handles them. */
export function classifyFileLink(href: string): FileLinkClassification {
  const candidate = href.trim()
  if (!candidate || candidate.startsWith('#')) {
    return { kind: 'external' }
  }
  const groupFile = parseGroupFileLink(candidate)
  if (groupFile) return { kind: 'group-file', ...groupFile }

  const fileUrl = LOCAL_FILE_URL.test(candidate)
  // A file URL's query is not part of the path it names.
  const local = fileUrl ? candidate.replace(LOCAL_FILE_URL, '').replace(/\?[^#]*/, '') : candidate
  const { path: raw, at } = workspacePlace(local)
  const placed = at && Object.keys(at).length > 0 ? { at } : {}
  let path = raw
  try {
    // A file URL is a URL: every escape in a name is decoded (`c%3A`, `a%2Cb.md`, as editors and `as_uri()` write them).
    // A bare path only has what markdown escaped: 先还原原文里的 %23，再解码一次，保留 %25 解码后产生的字面 %23。
    path = fileUrl ? raw.split('/').map(decodeURIComponent).join('/') : decodeURI(raw.replace(/%23/gi, '#'))
  } catch {
    // A literal '%' is valid in a filesystem name; preserve malformed URI text as a path.
  }
  // 用解码后的 path 判盘符:产出端把反斜杠百分号编码成 `C:%5CUsers%5C…` 时,raw 形态里
  // 分隔符还不是 `\`/`/`,拿 raw 去判会把单字母 scheme 正则又放进来吞掉它。
  if (URL_STYLE_DRIVE_PATH.test(path)) {
    return { kind: 'workspace-file', path: path.slice(1), ...placed }
  }
  if (WINDOWS_DRIVE_PATH.test(path)) {
    return { kind: 'workspace-file', path, ...placed }
  }
  if (EXPLICIT_URL_SCHEME.test(local)) {
    return { kind: 'external' }
  }
  return { kind: 'workspace-file', path, ...placed }
}

/** A conversation, optionally one message in it. The reader still checks access when opening it. */
type ConversationLink = { chatId: string; messageId?: string }

const MESSAGE_UUID = new RegExp(`^${UUID}$`, 'i')
const LINK = new RegExp(`^gugu-chat://(${UUID})(?:/(${UUID}))?/?$`, 'i')

/** A stable Markdown destination, shared by agent tools, chat and session transcripts. */
export function conversationLink(chatId: string, messageId?: string): string {
  const href = `gugu-chat://${chatId}${messageId ? `/${messageId}` : ''}`
  const parsed = parseConversationLink(href)
  if (!parsed || (messageId && !parsed.messageId)) throw new Error('A conversation link requires a chat UUID and, optionally, a message UUID')
  return href
}

/**
 * The link to a message that was read from the database. Links address messages by UUID; a failure notice written
 * before its id was one (`turn-failure:batch:<hash>`) is still a real message, and its link opens its conversation.
 */
export function storedMessageLink(chatId: string, messageId: string): string {
  return conversationLink(chatId, MESSAGE_UUID.test(messageId) ? messageId : undefined)
}

export function parseConversationLink(href: string): ConversationLink | null {
  const match = LINK.exec(href.trim())
  if (!match) return null
  return { chatId: match[1]!.toLowerCase(), ...(match[2] ? { messageId: match[2].toLowerCase() } : {}) }
}

/**
 * A message or a session written short: `msg:<id>` / `session:<id>`, the whole id or its first 8+ characters (owner
 * 2026-11-16, 2026-11-27: a reference is either a whole link the product wrote, or this — nothing in between). The
 * reader resolves it as it can see them (idPrefix.ts): a message in the chat the text is a message of, a session among
 * the reader's own.
 */
type ShortRef = { kind: 'msg' | 'session'; id: string }

const SHORT_REF = /^(msg|session):([0-9a-f]{8}[0-9a-f-]{0,28})$/i
/** Where one stands in prose: not inside a word, a path or a link. */
export const SHORT_REF_IN_TEXT = /(?<![\w:/-])(?:msg|session):[0-9a-f]{8}[0-9a-f-]{0,28}(?![\w-])/gi

export function parseShortRef(text: string): ShortRef | null {
  const match = SHORT_REF.exec(text.trim())
  if (!match) return null
  const id = match[2]!.toLowerCase()
  if (!MESSAGE_UUID.test(id) && !uuidPrefixRange(id)) return null
  return { kind: match[1]!.toLowerCase() as ShortRef['kind'], id }
}

type WidgetLink = { widgetId: string }
const WIDGET_LINK = /^gugu-widget:\/\/([^/?#\s<>]+)\/?$/i

/** Widget ids are database text ids, including historical message ids that are not UUIDs. */
function parseWidgetLink(href: string): WidgetLink | null {
  const match = WIDGET_LINK.exec(href.trim())
  if (!match) return null
  try {
    const widgetId = decodeURIComponent(match[1]!)
    return widgetId && !widgetId.includes('\0') ? { widgetId } : null
  } catch { return null }
}

export function widgetLink(widgetId: string): string {
  if (!widgetId || widgetId.includes('\0')) throw new Error('A widget link requires a nonempty text id')
  // URI-safe punctuation can still be Markdown syntax in a bare reference paragraph.
  const component = encodeURIComponent(widgetId).replace(/[!'()*_~]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `gugu-widget://${component}`
}

/** Beyond this a link stops being a link and starts being a payload. */
const MAX_APP_LINK_LENGTH = 2048;

interface ParsedAppLink {
  extensionId: string;
  tab: string;
  path: string;
  query: Record<string, string>;
  /** Where it opens: a session, a chat — or null, the App's own page. */
  place: LinkPlace | null;
}

const PLACE_KEYS = { chat: 'gugu.chat', session: 'gugu.session' } as const;

function buildAppLink(input: ParsedAppLink, scheme: string): string {
  const tab = input.tab;
  const segments = input.path.split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('path must not contain "." or ".." segments');
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query)) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('gugu.')) throw new Error(`query keys starting with "gugu." are gugu's own: ${key}`);
    if (typeof value === 'object') throw new Error(`query value for "${key}" must be a string, number or boolean`);
    search.append(key, String(value));
  }
  if (input.place) {
    const [kind, id] = 'chat' in input.place ? (['chat', input.place.chat] as const) : (['session', input.place.session] as const);
    search.append(PLACE_KEYS[kind], id);
  }
  const tail = segments.map(segment => encodeURIComponent(segment).replace(/[()]/g, escaped)).join('/');
  const query = search.toString();
  const link = `${scheme}://ext/${input.extensionId}/${tab}${tail ? `/${tail}` : ''}${query ? `?${query}` : ''}`;
  if (link.length > MAX_APP_LINK_LENGTH) {
    throw new Error(`link is longer than ${MAX_APP_LINK_LENGTH} characters — keep data in the App, put an id in the link`);
  }
  return link;
}

/** Stored chat/file links are independent of the build that writes or reads the message. */
export const APP_VARIANT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
export type ExtensionAppDetailLink = { kind: 'app-detail'; extensionId: string; deviceId?: string; variant?: string; /** Asked from inside the App: back returns there. Never in the URL. */ fromApp?: boolean }
export type AgentAppDetailLink = { kind: 'agent-app-detail'; agentId: string; deviceId?: string }
export type AppDetailLink = ExtensionAppDetailLink | AgentAppDetailLink

function validAgentAppDetail(target: AgentAppDetailLink): boolean {
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(target.agentId) && validDevice(target.deviceId)
}

function validDevice(deviceId: string | undefined): boolean {
  return deviceId === undefined || (!!deviceId && !/\s/.test(deviceId))
}

function validAppDetail(target: ExtensionAppDetailLink): boolean {
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(target.extensionId)
    && validDevice(target.deviceId)
    && (target.variant === undefined || (target.deviceId !== undefined && APP_VARIANT_NAME_PATTERN.test(target.variant)))
}
export type GuguLinkTarget =
  /** A chat. `beside`, never in the URL: a Ctrl/Cmd-click opens it beside what the screen view shows, as on its row. */
  | ({ kind: 'chat'; beside?: true } & ConversationLink)
  | ({ kind: 'widget' } & WidgetLink)
  | ({ kind: 'file' } & GroupFileLink)
  | ({ kind: 'app' } & ParsedAppLink)
  | AppDetailLink
  /**
   * A session. Optional hints, never in the URL: `projectId` / `deviceId` where the opener already knows them (a remote
   * session the task list does not draw is opened through its machine); `beside` keeps the screen view's layout.
   */
  | { kind: 'session'; sessionId: string; projectId?: string; deviceId?: string; beside?: true }
  | { kind: 'server-login'; code: string }

/** A tab reference for the local computer host, not a click destination or a grant. */
export type ComputerTabAddress = { kind: 'session' | 'chat'; id: string; tabId: string }
const computerTabPart = '[A-Za-z0-9_-]{1,128}'
const computerTab = new RegExp(`^gugu-(session|chat)://(${computerTabPart})/tab/(${computerTabPart})$`)

export function parseComputerTabLink(value: string): ComputerTabAddress | null {
  const found = computerTab.exec(value)
  const kind = found?.[1]
  return found?.[0] === value && (kind === 'session' || kind === 'chat') && found?.[2] && found[3]
    ? { kind, id: found[2], tabId: found[3] } : null
}

export function computerTabLink(ref: ComputerTabAddress): string {
  const link = `gugu-${ref.kind}://${ref.id}/tab/${ref.tabId}`
  if (!parseComputerTabLink(link)) throw new Error('Invalid scoped tab address')
  return link
}

/** An agent's session, found by the one opening a link (its machine's mapping, else its machine's session list). Not a URL. */
type AgentSessionTarget = { kind: 'session'; agentId: string; deviceId?: string }
/** What a click may open: any link target, or an agent's session named by the agent. */
export type OpenTarget = GuguLinkTarget | AgentSessionTarget

/**
 * A gugu URL read the same in every browser. Before Chromium 130 a custom scheme's URL has no host (`hostname` is empty and the
 * authority stays in `pathname`), so every gugu://ext link read as no link at all on those phones. The authority is taken from
 * the text, as a current browser reads it: case kept, an explicit port kept. The rest is read as https, with a backslash kept
 * as written (https would turn it into a slash). No authority, or an invalid one, is no gugu URL.
 */
export function readGuguUrl(raw: string): { url: URL; host: string; port: string } | null {
  let href: string
  try {
    const parsed = new URL(raw)
    if (!/^gugu(?:-[a-z0-9-]+)?:$/.test(parsed.protocol)) return null
    if (!parsed.href.startsWith(`${parsed.protocol}//`)) return null
    href = parsed.href.slice(parsed.protocol.length + 2)
  } catch { return null }
  const end = href.search(/[/?#]/)
  const authority = end === -1 ? href : href.slice(0, end)
  const hostPort = /^(?:[^@]*@)?([^:@]*)(?::(\d*))?$/.exec(authority)
  if (!hostPort?.[1] || authority.includes('\\')) return null
  try {
    return { url: new URL(`https://${href.replace(/\\/g, '%5C')}`), host: hostPort[1], port: hostPort[2] ?? '' }
  } catch { return null }
}


function serverLoginLink(url: URL, options: { supabaseUrl?: string }): GuguLinkTarget | null {
  if (options.supabaseUrl) {
    try {
      const base = new URL(options.supabaseUrl)
      if (url.origin === base.origin && url.pathname.replace(/\/+$/, '') === `${base.pathname.replace(/\/+$/, '')}/functions/v1/server-login`) {
        return { kind: 'server-login', code: url.searchParams.get('code')?.trim() ?? '' }
      }
    } catch { /* An invalid database URL cannot name a login approval. */ }
  }
  return null
}

function readAppDetail(url: URL, port: string): GuguLinkTarget | null {
  if (url.username || url.password || port || url.hash || !/^\/[^/]+$/.test(url.pathname)
    || [...url.searchParams.keys()].some((key) => !['device', 'variant'].includes(key) || url.searchParams.getAll(key).length !== 1)) return null
  const target: ExtensionAppDetailLink = { kind: 'app-detail', extensionId: url.pathname.slice(1),
    ...(url.searchParams.has('device') ? { deviceId: url.searchParams.get('device')! } : {}),
    ...(url.searchParams.has('variant') ? { variant: url.searchParams.get('variant')! } : {}) }
  return validAppDetail(target) ? target : null
}

function readAgentAppDetail(url: URL, port: string): GuguLinkTarget | null {
  if (url.username || url.password || port || url.hash || !/^\/[^/]+$/.test(url.pathname)
    || [...url.searchParams.keys()].some((key) => key !== 'device' || url.searchParams.getAll(key).length !== 1)) return null
  const target: AgentAppDetailLink = { kind: 'agent-app-detail', agentId: url.pathname.slice(1),
    ...(url.searchParams.has('device') ? { deviceId: url.searchParams.get('device')! } : {}) }
  return validAgentAppDetail(target) ? target : null
}

function readAppTabLink(raw: string, url: URL): GuguLinkTarget | null {
  if (raw.length > MAX_APP_LINK_LENGTH) return null
  const [appId, tab, ...rest] = url.pathname.split('/').filter(Boolean)
  if (!appId || !tab) return null
  let path: string
  try { path = rest.map(decodeURIComponent).join('/') } catch { return null }
  const chat = url.searchParams.get(PLACE_KEYS.chat)
  const session = url.searchParams.get(PLACE_KEYS.session)
  const query: Record<string, string> = Object.create(null) as Record<string, string>
  for (const [key, value] of url.searchParams) if (!key.startsWith('gugu.')) query[key] = value
  return { kind: 'app', extensionId: appId, tab, path, query, place: session ? { session } : chat ? { chat } : null }
}

function readResourceLink(url: URL, host: string): GuguLinkTarget | null {
  const id = url.pathname.slice(1)
  if (!id || id.includes('/') || url.search || url.hash) return null
  try {
    if (host === 'session') return { kind: 'session', sessionId: decodeURIComponent(id) }
    // A project's outward id is its group's chat id: an old project link opens that group.
    if (host === 'project') return { kind: 'chat', chatId: decodeURIComponent(id) }
  } catch { return null }
  return null
}

function readExternalChatLink(url: URL): GuguLinkTarget | null {
  const match = new RegExp(`^/(${UUID})(?:/message/(${UUID}))?/?$`, 'i').exec(url.pathname)
  return match ? { kind: 'chat', chatId: match[1]!.toLowerCase(), ...(match[2] ? { messageId: match[2].toLowerCase() } : {}) } : null
}

/** One reader for stored references and OS links. Only external invocation binds a link to a build's scheme. */
export function parseGuguLink(raw: string, options: { supabaseUrl?: string } = {}): GuguLinkTarget | null {
  const chat = parseConversationLink(raw)
  if (chat) return { kind: 'chat', ...chat }
  const widget = parseWidgetLink(raw)
  if (widget) return { kind: 'widget', ...widget }
  const file = parseGroupFileLink(raw)
  if (file) return { kind: 'file', ...file }
  let url: URL
  try { url = new URL(raw) } catch { return null }
  const login = serverLoginLink(url, options)
  if (login) return login
  const scheme = url.protocol
  const read = readGuguUrl(raw)
  if (!read) return null
  const { host, port } = read
  url = read.url
  if (host === 'app') {
    // One segment names the App detail. A tab link belongs to a build, never to a bundle or renderer origin.
    if (/^gugu(?:-dev|-beta)?:$/.test(scheme) && !url.username && !url.password && !port && !url.hash
      && /^\/[a-z0-9][a-z0-9-]{1,63}\/[a-z0-9][a-z0-9-]{0,31}(?:\/|$)/.test(url.pathname)) return readAppTabLink(raw, url)
    return readAppDetail(url, port)
  }
  if (host === 'agent-app') return readAgentAppDetail(url, port)
  if (host === 'ext') return readAppTabLink(raw, url)
  if (host === 'chat') return readExternalChatLink(url)
  if (host === 'file') {
    const target = parseGroupFileLink(`gugu-file://${url.pathname.slice(1)}${url.search}${url.hash}`)
    return target ? { kind: 'file', ...target } : null
  }
  return readResourceLink(url, host)
}

function serializeAppDetail(target: ExtensionAppDetailLink, scheme?: string): string {
  if (!scheme || !validAppDetail(target)) throw new Error('An App detail link needs an App id, the build scheme, and a device for its variant')
  const query = new URLSearchParams({ ...(target.deviceId ? { device: target.deviceId } : {}), ...(target.variant ? { variant: target.variant } : {}) })
  return `${scheme}://app/${target.extensionId}${query.size ? `?${query}` : ''}`
}

function serializeAgentAppDetail(target: AgentAppDetailLink, scheme?: string): string {
  if (!scheme || !validAgentAppDetail(target)) throw new Error('An agent detail link needs an agent id and the build scheme')
  const query = new URLSearchParams(target.deviceId ? { device: target.deviceId } : {})
  return `${scheme}://agent-app/${target.agentId}${query.size ? `?${query}` : ''}`
}

/** A stored reference by default; `scheme` asks for a link that invokes that installed build from outside. */
export function guguLink(target: Exclude<GuguLinkTarget, { kind: 'server-login' }>, scheme?: string): string {
  switch (target.kind) {
    case 'widget': return widgetLink(target.widgetId)
    case 'chat': {
      const stored = conversationLink(target.chatId, target.messageId)
      return scheme ? `${scheme}://chat/${target.chatId}${target.messageId ? `/message/${target.messageId}` : ''}` : stored
    }
    case 'file': {
      const stored = groupFileLink(target.itemId, target)
      return scheme ? `${scheme}://file/${stored.slice('gugu-file://'.length)}` : stored
    }
    case 'app':
      if (!scheme) throw new Error('An App link needs the build scheme')
      return buildAppLink(target, scheme)
    case 'app-detail': return serializeAppDetail(target, scheme)
    case 'agent-app-detail': return serializeAgentAppDetail(target, scheme)
    case 'session':
      if (!scheme) throw new Error('An external resource link needs the build scheme')
      return `${scheme}://session/${encodeURIComponent(target.sessionId).replace(/[()]/g, escaped)}`
  }
}

/** The same four inline pill subjects in a sent message and an editable draft. */
export function linkPillTarget(href: string) {
  const short = parseShortRef(href)
  if (short) return short.kind === 'session' ? { kind: 'session' as const, sessionId: short.id } : { kind: 'msg' as const, prefix: short.id }
  const target = parseGuguLink(href)
  return target?.kind === 'file' || target?.kind === 'chat' || target?.kind === 'session' ? target : null
}

type LinkTargetOwner = { id: string; contributes: { tabs: readonly { name: string }[] } }
type LinkTarget = Exclude<GuguLinkTarget, { kind: 'server-login' }>

function linkArgumentText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${field} must name its target`)
  return value
}

function appDetailLinkTarget(args: Record<string, unknown>, own: LinkTargetOwner): ExtensionAppDetailLink {
  const target: ExtensionAppDetailLink = { kind: 'app-detail', extensionId: args.app === undefined ? own.id : linkArgumentText(args.app, 'app'),
    ...(args.device === undefined ? {} : { deviceId: linkArgumentText(args.device, 'device') }),
    ...(args.variant === undefined ? {} : { variant: linkArgumentText(args.variant, 'variant') }) }
  if (!validAppDetail(target)) throw new Error('Invalid App detail reference: a variant needs a device and an ASCII slug')
  return target
}

function fileLinkTarget(args: Record<string, unknown>): LinkTarget {
  const file = typeof args.file === 'object' && args.file ? (args.file as { id?: unknown }).id : args.file
  if (typeof file === 'string' && !MESSAGE_UUID.test(file)) throw new Error("file is a chat file's entry or id: a working copy's file has no link, it goes by its path")
  const at = args.at == null ? undefined : Object.fromEntries(Object.entries(args.at as object).map(([key, value]: [string, unknown]) => {
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error('A file place has string or number values')
    return [key, String(value)]
  }))
  return { kind: 'file', itemId: linkArgumentText(file, 'file'), ...(at ? { at } : {}) }
}

function appTabLinkTarget(args: Record<string, unknown>, own: LinkTargetOwner): LinkTarget {
  const appId = args.app === undefined ? own.id : linkArgumentText(args.app, 'app')
  const tab = args.tab ?? (appId === own.id ? own.contributes.tabs[0]?.name : undefined)
  if (appId === own.id && !own.contributes.tabs.some((entry) => entry.name === tab)) throw new Error(`this App has no tab named: ${String(tab)}`)
  if (args.chat != null && args.session != null) throw new Error('An App link opens in one place')
  return {
    kind: 'app', extensionId: appId, tab: linkArgumentText(tab, 'tab'), path: typeof args.path === 'string' ? args.path : '',
    query: (args.query ?? {}) as Record<string, string>,
    place: args.chat != null ? { chat: linkArgumentText(args.chat, 'chat') } : args.session != null ? { session: linkArgumentText(args.session, 'session') } : null,
  }
}

/** App linkTo arguments; the only default is the caller's own first declared tab. No lookup or permission to open. */
export function linkTargetOf(args: Record<string, unknown>, own: LinkTargetOwner): LinkTarget {
  switch (args.kind ?? 'app') {
    case 'app-detail': return appDetailLinkTarget(args, own)
    case 'chat': return { kind: 'chat', chatId: linkArgumentText(args.chat, 'chat'), ...(args.message ? { messageId: linkArgumentText(args.message, 'message') } : {}) }
    case 'file': return fileLinkTarget(args)
    case 'session': return { kind: 'session', sessionId: linkArgumentText(args.session, 'session') }
    // A project is its group: `{ kind: 'project', project }` names the group's chat id.
    case 'project': return { kind: 'chat', chatId: linkArgumentText(args.project, 'project') }
    case 'app': return appTabLinkTarget(args, own)
    default: throw new Error(`Unknown link target: ${String(args.kind)}`)
  }
}
