import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { APP_PALETTE_COLORS, APP_PALETTE_SCALES, appPaletteCss } from '../../../../apps/desktop/src/session/app-runtime/ui/app-palette.mjs'
import { HOST_ELEMENTS, type HostElement } from '../../../../apps/desktop/src/session/app-runtime/ui/ui-elements'
import { createGugu } from '../../../../apps/desktop/src/session/app-runtime/create-gugu'
import { messageHost } from '../../../../apps/desktop/src/session/app-runtime/framed-host'
import { BRIDGE_ERRORS, BRIDGE_VERBS, type ExtensionBridgeMethod } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { APP_INSTALL_ARGS, APP_MANAGE_ARGS, APP_PACK_ARGS } from '../../../../apps/desktop/src/session/shared/extensions/app-tool-args'
import { HOST_LINKS } from '../../../../apps/desktop/src/session/shared/extensions/host-links'
import { HOST_CALLS, hostMembers } from '../../../../apps/desktop/src/session/shared/extensions/host-calls'
import { CAPABILITY_SAYS, extensionManifestSchema } from '../../../../apps/desktop/src/session/shared/extensions/manifest'

// The interface tables of the App guide pages (docs/guides/apps), written from the code they describe. A page holds each
// between `<!-- table: name -->` and `<!-- /table -->`; appGuidePages.test.ts keeps the page equal to it (`vitest --update` rewrites it).

const ROOT = join(__dirname, '../../../..')
const SESSION = join(ROOT, 'apps/desktop/src/session')
export const PAGES_DIR = join(ROOT, 'docs/guides/apps')

/** Every page, by its path under docs/guides/apps; the `apps-*.md` there only say where an older client's page went. */
export const pageFiles = (): string[] =>
  readdirSync(PAGES_DIR, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md') && !name.startsWith('apps-')).map((name) => name.replaceAll('\\', '/')).sort()
export const readPage = (file: string): string => readFileSync(join(PAGES_DIR, file), 'utf8')
export const topicOfPage = (file: string): string => file === 'index.md' ? 'apps' : `apps/${file.slice(0, -'.md'.length)}`

/** Code's own interfaces, read from their source: each member's signature and the words its comment has for an App. */
interface Member { name: string; signature: string; says: string; since: string | null }
const interfacesOf = (path: string): Map<string, Member[]> => {
  const source = ts.createSourceFile(path, readFileSync(join(SESSION, path), 'utf8'), ts.ScriptTarget.Latest, true)
  const found = new Map<string, Member[]>()
  for (const node of source.statements) {
    const members = ts.isInterfaceDeclaration(node) ? node.members : ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type) ? node.type.members : null
    if (members) found.set((node as ts.InterfaceDeclaration | ts.TypeAliasDeclaration).name.text, members.flatMap((member) => memberOf(member, source) ?? []))
  }
  return found
}
function memberOf(member: ts.TypeElement, source: ts.SourceFile): Member | null {
  const name = member.name!.getText(source)
  const signature = member.getText(source).replace(/^readonly /, '').replace(/;$/, '').replace(/\s+/g, ' ').replace(/; \}/g, ' }').replace(/(: |=> )void$/, '').replace(/: Promise<(.*)>$/, (_, value: string) => value === 'void' || value === 'unknown' ? '' : `: ${value}`)
  const comment = source.text.slice(member.getFullStart(), member.getStart(source)).replace(/^\s*(\/\*\*|\*\/|\*)\s?/gm, '').replace(/\*\/\s*$/, '').replace(/\s+/g, ' ').trim()
  if (comment.includes('@internal')) return null
  const since = /@since (\d+)/.exec(comment)?.[1] ?? null
  return { name, signature, says: (/@app (.*)$/.exec(comment)?.[1] ?? comment).replace(/ ?@since \d+/, '').trim(), since }
}
const API = interfacesOf('app-runtime/gugu-api.ts')
const TYPES = new Map([...interfacesOf('shared/extensions/bridge-protocol.ts'), ...interfacesOf('shared/extensions/app-runtime-protocol.ts'), ...interfacesOf('shared/extensions/bound-schedules.ts')])

const GROUPS = { files: 'GuguFiles', navigation: 'GuguNavigation', modal: 'GuguModal', clipboard: 'GuguClipboard', bind: 'GuguBind', chats: 'GuguChats', messages: 'GuguMessages', prompts: 'GuguPrompts', credentials: 'GuguCredentials', cloud: 'GuguCloud', sessions: 'GuguSessions', bindings: 'GuguBindings', pages: 'GuguPages', projection: 'GuguProjection', surfaces: 'GuguSurfaces' } as const

/** `window.gugu` by member (`files.open`), as gugu-api.ts declares it, without what is `@internal`. */
export function apiMembers(): Map<string, Member> {
  return new Map(API.get('GuguApi')!.flatMap((member): [string, Member][] =>
    Object.hasOwn(GROUPS, member.name) ? API.get(GROUPS[member.name as keyof typeof GROUPS])!.map((inner) => [`${member.name}.${inner.name}`, inner]) : [[member.name, member]]))
}

const never = () => new Promise<never>(() => undefined)
const deaf = { post: () => undefined, listen: () => undefined }
const modules = { files: never, codemirror: never, markdown: never }
const keysOf = (value: object, prefix = ''): string[] => Object.entries(value).flatMap(([key, member]) => member && typeof member === 'object' ? keysOf(member as object, `${prefix}${key}.`) : [prefix + key])
/** The members `gugu` really has in each place an App runs: the runtime builds them here (needs a window). */
export const hosts = () => ({
  computer: new Set(keysOf(createGugu({ apiVersion: 0, ...hostMembers('page', () => true, never, () => () => undefined) } as never, modules))),
  phone: new Set(keysOf(createGugu(messageHost(deaf, { framed: true }) as never, modules))),
  session: new Set(keysOf(createGugu(messageHost(deaf, { framed: true, session: true }) as never, modules))),
  // `withCall` is put on by program-host.ts itself.
  program: new Set([...keysOf(createGugu(messageHost(deaf, { program: true }) as never, { files: never })), 'withCall']),
  background: new Set(keysOf(createGugu(messageHost(deaf, { background: true }) as never, modules))),
})
let places: ReturnType<typeof hosts> | null = null
function whereFrom(name: string): string {
  places ??= hosts()
  const has = { computer: places.computer.has(name), phone: places.phone.has(name), program: places.program.has(name), background: places.background.has(name) }
  if (!has.computer && !has.phone) return has.program && has.background ? 'not on a page' : has.program ? 'a program only' : 'the background page only'
  if (!has.program && !has.background) return has.phone ? 'a page only' : 'a computer\'s page only'
  return [['a phone', has.phone || places.session.has(name)], ['a program', has.program], ['the background page', has.background]].filter(([, there]) => !there).map(([place]) => `not ${place === 'a phone' ? 'on' : 'in'} ${String(place)}`).join(', ')
}

/** The host call each member makes, where its name is not the member's own. */
const CALL_OF: Record<string, keyof typeof HOST_CALLS> = {
  'files.onChanged': 'appFiles.watch', 'files.showSelection': 'appFiles.selectionAction', 'navigation.go': 'navigationGo', 'navigation.onBack': 'navigationClaimBack',
  'cloud.on': 'cloud.subscribe', 'bindings.onSchedulesChanged': 'bindings.watchSchedules',
}
/** What listens needs the permission of what it tells of. */
const EVENT_NEEDS: Record<string, string> = { onAgentsChanged: 'agents:read', onProgramNotification: 'agents:tools', 'bindings.onSurface': 'chat:surface' }
function factsOf(name: string): string[] {
  const call = CALL_OF[name] ?? name.replace(/^files\./, 'appFiles.')
  const row = Object.hasOwn(HOST_CALLS, call) ? BRIDGE_VERBS[HOST_CALLS[call as keyof typeof HOST_CALLS].verb as ExtensionBridgeMethod] as { needs: unknown; gesture?: unknown } : null
  const needs = typeof row?.needs === 'string' ? row.needs : EVENT_NEEDS[name]
  return [...(needs ? [`needs \`${needs}\``] : []), ...(row?.gesture === true && name !== 'files.showSelection' ? ['in a click or key'] : [])]
}

function line(shown: string, { since }: Pick<Member, 'since'>, facts: string[], says: string): string {
  if (!says) throw new Error(`${shown} has no words: write them in its comment`)
  const notes = [...facts, ...(since ? [`API ${since}`] : [])].filter(Boolean)
  return `- \`${shown}\`${notes.length ? ` (${notes.join('; ')})` : ''}: ${says}`
}
function apiTable(names: string[]): string {
  const members = apiMembers()
  return names.map((name) => {
    const member = members.get(name)
    if (!member) throw new Error(`gugu.${name} is not in gugu-api.ts`)
    return line(`gugu.${name.slice(0, name.length - member.name.length)}${member.signature}`, member, [...factsOf(name), whereFrom(name)], member.says)
  }).join('\n')
}
const handleTable = (name: string, as: string): string => API.get(name)!.map((member) => line(`${as}.${member.signature}`, member, [], member.says)).join('\n')
/** A field as it is read: its type only when plain words of the language say it. */
function fieldsTable(name: string): string {
  return TYPES.get(name)!.map((member) => {
    const type = member.signature.slice(member.signature.indexOf(':') + 2)
    const optional = /^\w+\?/.test(member.signature) ? '?' : ''
    return line(`${member.name}${optional}${type.length <= 60 && !/[A-Z{]/.test(type.replace(/'[^']*'/g, '')) ? `: ${type}` : ''}`, member, [], member.says)
  }).join('\n')
}

interface Schema { description?: string; shape?: Record<string, Schema>; def?: { innerType?: Schema; element?: Schema; type?: string } }
const inner = (schema: Schema): Schema => schema.def?.innerType ?? schema.def?.element ?? schema
function shapeAt(path: string): Record<string, Schema> {
  let at = extensionManifestSchema as unknown as Schema
  const open = (schema: Schema) => { let one = schema; while (!one.shape && inner(one) !== one) one = inner(one); return one }
  for (const key of path.split('.').filter(Boolean)) at = open(at).shape![key]!
  return open(at).shape!
}
/** manifest.json's fields as `contributes.tabs.name`, each with the words its schema has. */
export function manifestFields(path: '' | 'permissions' | 'contributes' | 'contributes.tabs'): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(shapeAt(path)).map(([name, schema]) => [name, schema.description]))
}
function manifestTable([path, ...names]: string[]): string {
  const fields = manifestFields((path === '-' ? '' : path) as 'permissions')
  return names.map((name) => {
    if (!fields[name]) throw new Error(`manifest.json's ${path}.${name} has no words: describe() it in manifest.ts`)
    return `- \`${name}\`: ${fields[name]}`
  }).join('\n')
}

/** A tool's arguments in the words its own schema has; one without words is for the page to say (appGuideApi.test.ts). */
export const TOOL_ARGS = { app_install: APP_INSTALL_ARGS, app_pack: APP_PACK_ARGS, app_manage: APP_MANAGE_ARGS } as unknown as Record<string, Record<string, Schema>>
function argsTable(tool: string): string {
  return Object.entries(TOOL_ARGS[tool]!).flatMap(([name, schema]) => {
    const says = schema.description ?? inner(schema).description
    return says ? [`- \`${name}\`: ${says}`] : []
  }).join('\n')
}

const apiSince = (version: number | undefined) => version === undefined ? '' : ` (API ${version})`
function elementsTable(elements: Readonly<Record<string, HostElement>>): string {
  return Object.entries(elements).map(([name, element]) => [
    `- \`<${name}>\`${apiSince(element.since)}: ${element.says}.`,
    ...Object.entries(element.attributes).map(([attribute, row]) => `  - \`${attribute}\`${apiSince(row.since)}: ${row.says}`),
    ...Object.entries(element.members ?? {}).map(([member, says]) => `  - ${member.includes('`') ? member : `\`${member}\``}: ${says}`),
  ].join('\n')).join('\n')
}

/** Colours by what they are for, names for the same thing together; scales by family, each step with its size. */
function tokensTable(): string {
  const uses = new Map<string, string[]>()
  for (const [name, , says] of APP_PALETTE_COLORS) uses.set(says, [...(uses.get(says) ?? []), `\`${name}\``])
  const css = appPaletteCss(readFileSync(join(ROOT, 'apps/desktop/src/styles/tokens.css'), 'utf8'))
  const families = new Map<string, string[]>()
  for (const [name] of APP_PALETTE_SCALES) {
    const value = css.slice(css.indexOf(`${name}: `) + name.length + 2).split(';', 1)[0]!
    const [, family, step] = /^(--em-.+)-([^-]+)$/.exec(name) ?? [null, name, null]
    const scaled = /^calc\(([\d.]+px) \* var\(--(text|title)-scale, 1\)\)$/.exec(value)
    const size = scaled ? `${scaled[1]} (${scaled[2] === 'text' ? 'follows the phone’s system text size' : 'grows more gently with the phone’s system text size'})` : value
    if (step === null) families.set(`\`${name}\``, [size])
    else families.set(`\`${family}-*\``, [...(families.get(`\`${family}-*\``) ?? []), scaled || /^[\d.]+(px|ms)$/.test(value) ? `${step} ${size}` : step!])
  }
  return [
    ...[...uses].map(([says, names]) => `- ${names.join(', ')}: ${says}`),
    ...[...families].map(([family, steps]) => `- ${family}: ${steps.join(', ')}`),
  ].join('\n')
}

/** The pages of a section, each by its title; `apps` lists every page. */
function pagesTable(section: string): string {
  return pageFiles().filter((file) => file !== 'index.md' && (section === 'apps' || file.startsWith(`${section}/`)))
    .map((file) => `- \`${topicOfPage(file)}\`: ${readPage(file).split('\n', 1)[0]!.slice('# '.length)}`).join('\n')
}

/** What a page's marker stands for; an unknown name throws. */
export function tableOf(marker: string, elements: Readonly<Record<string, HostElement>> = HOST_ELEMENTS): string {
  const [name, ...rest] = marker.split(' ')
  switch (name) {
    case 'elements': return elementsTable(elements)
    case 'tokens': return tokensTable()
    case 'pages': return pagesTable(rest[0]!)
    case 'calls': return apiTable(rest)
    case 'handle': return handleTable(rest[0]!, rest[1]!)
    case 'fields': return fieldsTable(rest[0]!)
    case 'manifest': return manifestTable(rest)
    case 'args': return argsTable(rest[0]!)
    case 'capabilities': return Object.entries(CAPABILITY_SAYS).map(([word, says]) => `- \`${word}\`: ${says}`).join('\n')
    case 'host-links': return HOST_LINKS.map((name) => `\`${name}\``).join(', ')
    case 'errors': return Object.entries(BRIDGE_ERRORS).map(([code, says]) => `- \`${code}\`: ${says}`).join('\n')
    default: throw new Error(`no interface table named ${marker}`)
  }
}

const TABLE = /<!-- table: (.+?) -->\n[\s\S]*?<!-- \/table -->/g
export const tablesIn = (text: string): string[] => [...text.matchAll(TABLE)].map(([, name]) => name!)
export const withTables = (text: string, elements?: Readonly<Record<string, HostElement>>): string =>
  text.replace(TABLE, (_, name: string) => `<!-- table: ${name} -->\n${tableOf(name, elements)}\n<!-- /table -->`)

/** A page's runnable example: its fenced blocks by the file name written before each (`main.html`, `app.js`). */
export function exampleOf(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/`([\w./-]+)`:\n\n```\w+\n([\s\S]*?)```/g)].map(([, name, code]) => [name!, code!]))
}
