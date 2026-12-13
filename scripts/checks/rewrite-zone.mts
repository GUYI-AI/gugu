// A rewrite's affected zone must be rewritten. The zone and the whitelist live in scripts/checks/rewrite-zone.json:
// `zone` names files (`path`) or blocks (`path#Name`); `keep` names blocks judged to stay as they are (`block`, or
// several sharing one reason as `blocks`), each with why; `out` names files looked at and left out of the zone, with why
// (read by people, not by this check).
// Every block of the zone, as it is on the base, that the whitelist does not keep must be gone or changed on the head;
// one still there with the same text fails, listed as `path#Name`. So does one whose text, its name aside, turns up in a
// block of a source file the change touched or added: a block moved to another file, or renamed, is not rewritten, and
// fails as `path#Name → path#NewName`. The whitelist only permits a block to stay the same: a kept block may change like
// any other.
//
// A block is a top-level declaration of a TypeScript file (function, class, interface, type, enum, namespace, each
// variable), a class split into its members (`Class.member`). Imports and re-exports are not blocks. A block is known
// by its file and name, not its line: moving it within its file does not change it. Its text is compared as the
// TypeScript printer prints it without comments, runs of whitespace as one space: reformatting is not a rewrite, nor is a
// comment anywhere in it. Several declarations of one name (overloads, get and set) are one block.
//
// The manifest belongs to the pull request that adds it, and stays in it through the merge: the merged head is what is
// checked. On a base that already has it, the check does nothing (a later PR must not be held to this rewrite); remove
// it in a later PR.
//
//   node scripts/checks/rewrite-zone.mts                   base: GUGU_ESLINT_BASE_REF (CI: HEAD^1), else merge-base with origin/dev
//   node scripts/checks/rewrite-zone.mts --base <ref>
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const MANIFEST = 'scripts/checks/rewrite-zone.json'

export type Keep = { block: string; why: string } | { blocks: string[]; why: string }
export type Manifest = { pr: number; zone: string[]; keep: Keep[]; out?: { file: string; why: string }[] }

const SOURCE = /\.[cm]?[jt]sx?$/
const printer = ts.createPrinter({ removeComments: true })

/** Every block of a file: its name (`Name` or `Class.member`) and its text as printed without comments. */
export function blocks(text: string, file = 'file.ts'): Map<string, string> {
  const kind = /\.[cm]?jsx?$/.test(file) ? (file.endsWith('x') ? ts.ScriptKind.JSX : ts.ScriptKind.JS) : file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const out = new Map<string, string>()
  const add = (name: string, node: ts.Node) => {
    const body = printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/\s+/g, ' ').trim()
    out.set(name, out.has(name) ? `${out.get(name)} ${body}` : body)
  }
  for (const statement of source.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      const name = statement.name.text
      // The class's own text, its members left out: heritage, decorators and modifiers.
      add(name, ts.factory.updateClassDeclaration(statement, statement.modifiers, statement.name, statement.typeParameters, statement.heritageClauses, []))
      statement.members.forEach((member, index) => add(`${name}.${memberName(member, source) ?? `#${index}`}`, member))
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        add(declaration.name.getText(source), statement.declarationList.declarations.length === 1 ? statement : declaration)
      }
    } else if ((ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
      || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) && statement.name) {
      add(statement.name.getText(source), statement)
    } else if (!ts.isImportDeclaration(statement) && !ts.isImportEqualsDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      // A statement with no name (an export default expression, top-level code): known by its opening words.
      add(`<${statement.getText(source).replace(/\s+/g, ' ').slice(0, 40)}>`, statement)
    }
  }
  return out
}

function memberName(member: ts.ClassElement, source: ts.SourceFile): string | null {
  if (ts.isConstructorDeclaration(member)) return 'constructor'
  if (ts.isClassStaticBlockDeclaration(member)) return 'static'
  return member.name ? member.name.getText(source) : null
}

/** A block's text without its name and the modifiers a move to another place adds or drops (export, private…). */
export function nameless(name: string, text: string): string {
  const own = name.slice(name.lastIndexOf('.') + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(/^(?:(?:export|default|declare|function|private|public|protected|static|readonly|override)\s+)+/, '')
    .replace(new RegExp(`(^|[^\\w$#])${own}(?![\\w$])`), '$1_')
}

/** Within `name`: the block itself, or one of its members. */
function within(block: string, name: string): boolean {
  return block === name || block.startsWith(`${name}.`)
}

export type Read = (file: string) => string | null

type Parsed = { base: Map<string, string> | null; head: Map<string, string> }

/**
 * The blocks that stayed the same though the zone holds them and the whitelist does not, in their file or moved into a
 * touched one; errors for a wrong manifest. `touched`: the source files the change touched or added.
 */
export function judge(manifest: Manifest, base: Read, head: Read, touched: string[] = []): { unchanged: string[]; errors: string[] } {
  const errors: string[] = []
  const files = new Map<string, Parsed>()
  const of = (file: string): Parsed => {
    let found = files.get(file)
    if (!found) {
      const before = base(file)
      const after = head(file)
      files.set(file, found = { base: before === null ? null : blocks(before, file), head: after === null ? new Map() : blocks(after, file) })
    }
    return found
  }
  const kept = whitelisted(manifest, of, errors)
  const moved = arrivals(touched, of)
  const unchanged: string[] = []
  for (const entry of manifest.zone) {
    const { file, name } = split(entry)
    const { base: before, head: after } = of(file)
    if (!before) { errors.push(`${file}: not on the base`); continue }
    const zone = [...before.keys()].filter(one => !name || within(one, name))
    if (name && !zone.length) errors.push(`${entry}: no such block on the base`)
    for (const one of zone) {
      const id = `${file}#${one}`
      if (kept.has(id) || unchanged.some(line => line === id || line.startsWith(`${id} →`))) continue
      const text = before.get(one)!
      if (after.get(one) === text) { unchanged.push(id); continue }
      const to = moved.get(nameless(one, text))?.find(target => target !== id)
      if (to) unchanged.push(`${id} → ${to}`)
    }
  }
  return { unchanged, errors }
}

function split(entry: string): { file: string; name: string | null } {
  const at = entry.indexOf('#')
  return at < 0 ? { file: entry, name: null } : { file: entry.slice(0, at), name: entry.slice(at + 1) }
}

/** The whitelisted blocks, `path#Name`, each checked against the base and the zone. */
function whitelisted(manifest: Manifest, of: (file: string) => Parsed, errors: string[]): Set<string> {
  const kept = new Set<string>()
  const keeps = manifest.keep.flatMap(entry => ('blocks' in entry ? entry.blocks : [entry.block]).map(block => ({ block, why: entry.why })))
  for (const { block, why } of keeps) {
    const { file, name } = split(block)
    if (!name) { errors.push(`${block}: a whitelist entry names a block (path#Name)`); continue }
    if (!why?.trim()) errors.push(`${block}: says why it stays`)
    const found = [...(of(file).base?.keys() ?? [])].filter(one => within(one, name))
    if (!found.length) errors.push(`${block}: no such block on the base`)
    if (!manifest.zone.some(entry => { const zone = split(entry); return zone.file === file && (!zone.name || within(name, zone.name) || within(zone.name, name)) })) {
      errors.push(`${block}: not in the zone`)
    }
    for (const one of found) kept.add(`${file}#${one}`)
  }
  return kept
}

/** The blocks of the touched files that are new or changed there, by their nameless text: where a block may have moved. */
function arrivals(touched: string[], of: (file: string) => Parsed): Map<string, string[]> {
  const by = new Map<string, string[]>()
  for (const file of new Set(touched)) {
    const { base: before, head: after } = of(file)
    for (const [name, text] of after) {
      const was = before?.get(name)
      if (was !== undefined && nameless(name, was) === nameless(name, text)) continue
      const key = nameless(name, text)
      by.set(key, [...(by.get(key) ?? []), `${file}#${name}`])
    }
  }
  return by
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
}

function baseRef(argv: string[]): string | null {
  const given = argv.indexOf('--base')
  if (given >= 0) return argv[given + 1] ?? null
  if (process.env.GUGU_ESLINT_BASE_REF !== undefined) return process.env.GUGU_ESLINT_BASE_REF || null
  try { return git(['merge-base', 'HEAD', 'origin/dev']).trim() } catch { return null }
}

export function main(argv: string[]): number {
  if (!existsSync(MANIFEST)) { console.log('rewrite-zone: no manifest'); return 0 }
  const base = baseRef(argv)
  if (!base) {
    // A push to a branch, not a pull request: there is no rewrite to compare.
    console.log('rewrite-zone: no base to compare with (not a pull request); nothing checked')
    return 0
  }
  const onBase = (file: string) => { try { return git(['show', `${base}:${file}`]) } catch { return null } }
  if (onBase(MANIFEST) !== null) { console.log(`rewrite-zone: the manifest is already on ${base}; it belongs to the PR that added it`); return 0 }
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest
  const touched = [...git(['diff', '--name-only', base]).split('\n'), ...git(['ls-files', '--others', '--exclude-standard']).split('\n')]
    .filter(file => SOURCE.test(file))
  const { unchanged, errors } = judge(manifest, onBase, file => existsSync(file) ? readFileSync(file, 'utf8') : null, touched)
  for (const error of errors) console.error(`rewrite-zone: manifest: ${error}`)
  if (unchanged.length) {
    console.error(`rewrite-zone: ${unchanged.length} block(s) of #${manifest.pr}'s zone are unchanged and not on its whitelist (${MANIFEST}):`)
    for (const one of unchanged) console.error(`  ${one}`)
  }
  if (errors.length || unchanged.length) return 1
  console.log(`rewrite-zone: every block of #${manifest.pr}'s zone outside its whitelist was rewritten or removed`)
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
