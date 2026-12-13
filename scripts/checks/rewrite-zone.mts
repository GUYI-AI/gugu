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
// by its file and name, not its line: moving it within its file does not change it. Its text is compared token by
// token, trivia left out: reformatting is not a rewrite, nor is a comment anywhere in it, a trailing comma or a
// semicolon; a string is compared by its value, its quotes aside and every character of it counted. Several declarations
// of one name (overloads, get and set) are one block. A move is found by the text with the block's own name left out,
// where it is declared and wherever the file's checker binds a name to it (a recursive call, `this.member`).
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

/** A block's text, and the same with its own name (declared and referred to) and the modifiers a move adds or drops left out. */
export type Block = { text: string; nameless: string }

/** Modifiers a block gains or loses moving between a file, a class and the top level. */
const PLACE = new Set([ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DefaultKeyword, ts.SyntaxKind.DeclareKeyword, ts.SyntaxKind.FunctionKeyword,
  ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword,
  ts.SyntaxKind.ReadonlyKeyword, ts.SyntaxKind.OverrideKeyword])

/** One file, parsed with a checker of its own (no lib, no imports followed): enough to tell what a name is bound to. */
function parse(text: string, file: string): { source: ts.SourceFile; checker: ts.TypeChecker } {
  const kind = /\.[cm]?jsx?$/.test(file) ? (file.endsWith('x') ? ts.ScriptKind.JSX : ts.ScriptKind.JS) : file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, allowJs: true, types: [] }
  const host: ts.CompilerHost = {
    getSourceFile: name => name === file ? source : undefined,
    getDefaultLibFileName: () => 'lib.d.ts', writeFile: () => {}, getCurrentDirectory: () => '', getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true, getNewLine: () => '\n', fileExists: name => name === file, readFile: () => undefined,
  }
  return { source, checker: ts.createProgram([file], options, host).getTypeChecker() }
}

/**
 * A node as its tokens: trivia (whitespace, comments) is not a token, so layout and comments do not count; a string is
 * its value, so its quotes do not count and its content does. A trailing comma and a semicolon are layout.
 */
function tokens(node: ts.Node, source: ts.SourceFile, self: ts.Symbol | undefined, checker: ts.TypeChecker, skip: (child: ts.Node) => boolean): { text: string[]; nameless: string[] } {
  const text: string[] = []
  const nameless: string[] = []
  const visit = (at: ts.Node) => {
    if (at.kind >= ts.SyntaxKind.FirstJSDocNode && at.kind <= ts.SyntaxKind.LastJSDocNode) return
    const children = at.getChildren(source)
    if (children.length) {
      children.forEach((child, index) => {
        if (skip(child)) return
        if (child.kind === ts.SyntaxKind.CommaToken && at.kind === ts.SyntaxKind.SyntaxList && index === children.length - 1) return
        visit(child)
      })
      return
    }
    if (at.kind === ts.SyntaxKind.SemicolonToken || at.kind === ts.SyntaxKind.EndOfFileToken) return
    const token = word(at, source)
    text.push(token)
    if (at.parent === node && PLACE.has(at.kind)) return
    nameless.push(self && (ts.isIdentifier(at) || ts.isPrivateIdentifier(at)) && named(at, checker) === self ? '_' : token)
  }
  visit(node)
  return { text, nameless }
}

function word(token: ts.Node, source: ts.SourceFile): string {
  // A tagged template reads its raw text (`String.raw`), so it is compared raw, interpolated or not.
  const tagged = ts.isNoSubstitutionTemplateLiteral(token) && ts.isTaggedTemplateExpression(token.parent)
  if (ts.isStringLiteral(token) || (ts.isNoSubstitutionTemplateLiteral(token) && !tagged)) return `"${JSON.stringify(token.text)}"`
  if (ts.isTemplateLiteralToken(token)) return JSON.stringify(token.rawText ?? token.text)
  return token.getText(source)
}

function named(identifier: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  try { return checker.getSymbolAtLocation(identifier) } catch { return undefined }
}

/** Every block of a file, by its name (`Name` or `Class.member`). */
export function blocks(text: string, file = 'file.ts'): Map<string, Block> {
  const { source, checker } = parse(text, file)
  const out = new Map<string, Block>()
  const add = (name: string, node: ts.Node, declared?: ts.Node, skip: (child: ts.Node) => boolean = () => false) => {
    const self = declared ? named(declared, checker) : undefined
    const read = tokens(node, source, self, checker, skip)
    const was = out.get(name)
    out.set(name, { text: [was?.text, ...read.text].filter(Boolean).join(' '), nameless: [was?.nameless, ...read.nameless].filter(Boolean).join(' ') })
  }
  for (const statement of source.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      const name = statement.name.text
      // The class's own text, its members left out: heritage, decorators and modifiers.
      add(name, statement, statement.name, child => child.kind === ts.SyntaxKind.SyntaxList && child.getChildren(source).some(ts.isClassElement))
      statement.members.forEach((member, index) => add(`${name}.${memberName(member, source) ?? `#${index}`}`, member, member.name))
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        add(declaration.name.getText(source), statement.declarationList.declarations.length === 1 ? statement : declaration, declaration.name)
      }
    } else if ((ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
      || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) && statement.name) {
      add(statement.name.getText(source), statement, statement.name)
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

/** Within `name`: the block itself, or one of its members. */
function within(block: string, name: string): boolean {
  return block === name || block.startsWith(`${name}.`)
}

export type Read = (file: string) => string | null

type Parsed = { base: Map<string, Block> | null; head: Map<string, Block> }

/**
 * The blocks that stayed the same though the zone holds them and the whitelist does not, in their file or moved into a
 * touched one; errors for a wrong manifest. `touched`: the source files the change touched or added.
 */
export function judge(manifest: Manifest, base: Read, head: Read, touched: string[] = []): { unchanged: string[]; errors: string[]; checked: number } {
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
  // Zone entries may overlap (a file and a block of it): each block is held once.
  const held = new Set<string>()
  for (const entry of manifest.zone) {
    const { file, name } = split(entry)
    const { base: before, head: after } = of(file)
    if (!before) { errors.push(`${file}: not on the base`); continue }
    const zone = [...before.keys()].filter(one => !name || within(one, name))
    if (name && !zone.length) errors.push(`${entry}: no such block on the base`)
    for (const one of zone) {
      const id = `${file}#${one}`
      if (kept.has(id) || held.has(id)) continue
      held.add(id)
      const block = before.get(one)!
      if (after.get(one)?.text === block.text) { unchanged.push(id); continue }
      const to = moved.get(block.nameless)?.find(target => target !== id)
      if (to) unchanged.push(`${id} → ${to}`)
    }
  }
  return { unchanged, errors, checked: held.size }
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
    for (const [name, block] of after) {
      if (before?.get(name)?.nameless === block.nameless) continue
      by.set(block.nameless, [...(by.get(block.nameless) ?? []), `${file}#${name}`])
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
  // NUL-separated: git quotes a path with non-ASCII characters otherwise, and the quoted path matches no extension.
  const touched = [...git(['diff', '-z', '--name-only', base]).split('\0'), ...git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0')]
    .filter(file => SOURCE.test(file))
  const { unchanged, errors, checked } = judge(manifest, onBase, file => existsSync(file) ? readFileSync(file, 'utf8') : null, touched)
  for (const error of errors) console.error(`rewrite-zone: manifest: ${error}`)
  if (unchanged.length) {
    console.error(`rewrite-zone: ${unchanged.length} of ${checked} block(s) of #${manifest.pr}'s zone outside its whitelist are unchanged (${MANIFEST}):`)
    for (const one of unchanged) console.error(`  ${one}`)
  }
  if (errors.length || unchanged.length) return 1
  console.log(`rewrite-zone: all ${checked} block(s) of #${manifest.pr}'s zone outside its whitelist were rewritten or removed`)
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
