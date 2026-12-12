// One walk over the repo and one TypeScript parse per script, shared by the checks that read source as an AST: file URL
// paths (here, every script), effect-fetch-state.mts (the renderer's sources) and loop-motion.mts (JS-driven animation
// loops in renderer and package sources). Exits 1 on any finding.
//
// File URL paths: a file URL string or `new URL(import.meta.url).pathname` used as a filesystem path keeps its percent
// encoding, so a non-ASCII path (this repo is full of them) never matches. Use fileURLToPath(...).
import { readFileSync, readdirSync } from 'node:fs'
import { extname } from 'node:path'
import ts from 'typescript'
import { RULES, isRuleSource, report } from './effect-fetch-state.mts'
import { isLoopMotionSource, loopMotionLines } from './loop-motion.mts'
import { isMenuWidthSource, menuWidthOverrides } from './menu-width.mts'

const SCRIPT_EXTENSIONS = new Set(['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx'])
const SKIPPED_DIRECTORIES = new Set(['.git', '.next', '.vite', 'build', 'coverage', 'dist', 'node_modules', 'out', 'playwright-report', 'test-results'])

/** Repo-relative `/` paths of the scripts under `dir`, in path order. */
function scripts(dir = ''): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir || '.', { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) { if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...scripts(path)) }
    else if (entry.isFile() && SCRIPT_EXTENSIONS.has(extname(entry.name).toLowerCase())) files.push(path)
  }
  return files.sort()
}

const kind = (path: string) => {
  const extension = extname(path).toLowerCase()
  return ['.tsx', '.jsx'].includes(extension) ? ts.ScriptKind.TSX : ['.js', '.mjs', '.cjs'].includes(extension) ? ts.ScriptKind.JS : ts.ScriptKind.TS
}

function unwrap(node: ts.Node): ts.Node {
  let current = node
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isTypeAssertionExpression(current)
    || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) current = current.expression
  return current
}

/** `` `file://${process.argv[1]}` `` */
function isFileUrlArgvTemplate(node: ts.Node): boolean {
  if (!ts.isTemplateExpression(node) || node.head.text !== 'file://' || node.templateSpans.length !== 1 || node.templateSpans[0]!.literal.text !== '') return false
  const access = unwrap(node.templateSpans[0]!.expression)
  if (!ts.isElementAccessExpression(access)) return false
  const receiver = unwrap(access.expression), index = unwrap(access.argumentExpression)
  return ts.isPropertyAccessExpression(receiver) && ts.isIdentifier(receiver.expression) && receiver.expression.text === 'process'
    && receiver.name.text === 'argv' && ts.isNumericLiteral(index) && index.text === '1'
}

/** `new URL(…import.meta.url…).pathname` */
function isImportMetaUrlPathname(node: ts.Node): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'pathname') return false
  const receiver = unwrap(node.expression)
  return ts.isNewExpression(receiver) && ts.isIdentifier(receiver.expression) && receiver.expression.text === 'URL'
    && Boolean(receiver.arguments?.some((argument) => {
      const url = unwrap(argument)
      return ts.isPropertyAccessExpression(url) && url.name.text === 'url' && ts.isMetaProperty(url.expression)
        && url.expression.keywordToken === ts.SyntaxKind.ImportKeyword && url.expression.name.text === 'meta'
    }))
}

const urlProblems: string[] = [], loopMotion: string[] = [], menuWidths: string[] = []
const found = Object.fromEntries(Object.keys(RULES).map((rule) => [rule, {}])) as Record<keyof typeof RULES, Record<string, number[]>>
const files = scripts()
for (const path of files) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, kind(path))
  const diagnostic = (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics[0]
  if (diagnostic) urlProblems.push(`file URL path guard error: ${path}: TypeScript parse error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
  else {
    const visit = (node: ts.Node): void => {
      const rule = isFileUrlArgvTemplate(node) ? 'encoded-entry-guard' : isImportMetaUrlPathname(node) ? 'encoded-pathname' : null
      if (rule) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
        urlProblems.push(`${path}:${line + 1}:${character + 1}: unsafe file URL path handling (${rule}); use fileURLToPath(...)`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  if (isRuleSource(path)) for (const [rule, linesOf] of Object.entries(RULES)) {
    const lines = linesOf(source)
    if (lines.length > 0) found[rule as keyof typeof RULES][path] = lines
  }
  if (isMenuWidthSource(path)) for (const line of menuWidthOverrides(source)) menuWidths.push(`${path}:${line}`)
  if (isLoopMotionSource(path)) {
    const lines = loopMotionLines(source)
    if (lines.length > 0) loopMotion.push(`loop-motion: ${path}: ${lines.join(', ')}`)
  }
}

for (const problem of urlProblems) console.error(problem)
if (urlProblems.length > 0) console.error(`file URL path guard failed: ${urlProblems.length} violation(s) across ${files.length} files`)
else console.log(`file URL path guard passed: ${files.length} files scanned, 0 violations`)
const effect = report(found)
console.log(effect.length > 0 ? effect.join('\n') : 'effect-fetch-state: clean')
if (loopMotion.length > 0) console.log([...loopMotion, 'A looping animation is CSS keyframes that stop when unseen (data-animation-off), not a JS frame loop: scripts/checks/loop-motion.mts'].join('\n'))
else console.log('loop-motion: clean')
if (menuWidths.length > 0) console.error([...menuWidths, 'Menu width: remove call-site widths; use the shared sizing in components/ui/Menu.tsx.'].join('\n'))
else console.log('menu-width: clean')
if (urlProblems.length + effect.length + loopMotion.length + menuWidths.length > 0) process.exitCode = 1
