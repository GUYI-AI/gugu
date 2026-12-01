import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import eslint from 'eslint'

const { ESLint, Linter } = eslint
const root = fileURLToPath(new URL('../..', import.meta.url))
const defaultBaseline = fileURLToPath(new URL('./ast-rule-draft-baseline.json', import.meta.url))
const prefix = 'gugu-ast/'
const extensions = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.mts'])
const coreRules = new Linter().getRules()
const restrictedSyntax = coreRules.get('no-restricted-syntax')
const assertion = ':matches(TSAsExpression,TSTypeAssertion)'
const castToAny = `${assertion} > TSAnyKeyword.typeAnnotation`
const runtimeModule = [
  "ImportDeclaration[importKind!='type']:matches([specifiers.length=0],:has(> ImportDefaultSpecifier),:has(> ImportNamespaceSpecifier),:has(> ImportSpecifier[importKind!='type']))",
  "ExportNamedDeclaration[source][exportKind!='type']:has(> ExportSpecifier[exportKind!='type'])",
  "ExportAllDeclaration[exportKind!='type']",
  'ImportExpression',
  "CallExpression:matches([callee.name='require'],[callee.object.name='module'][callee.property.name='require'])",
  "TSImportEqualsDeclaration[importKind!='type'][moduleReference.type='TSExternalModuleReference']",
].join(',')
const renderer = ['apps/desktop/src/**/*.{ts,tsx,js,jsx,cjs,mjs,cts,mts}']
const tests = ['tests/**', '**/__tests__/**', '**/*.{test,spec}.{ts,tsx,js,jsx,cjs,mjs,cts,mts}']

function moduleName(node) {
  const value = node.source ?? node.arguments?.[0] ?? node.moduleReference?.expression
  if (value?.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value?.type === 'TemplateLiteral' && value.expressions.length === 0) return value.quasis[0].value.cooked
  return undefined
}

function electronTarget(node, filename) {
  const name = moduleName(node)
  if (!name) return undefined
  const specifier = name.split('?')[0]
  let target
  if (specifier === '@main' || specifier.startsWith('@main/')) {
    target = path.resolve(root, 'apps/desktop/electron/session/main', specifier.slice(5).replace(/^\//, ''))
  } else if (specifier === '@root' || specifier.startsWith('@root/')) {
    target = path.resolve(root, 'apps/desktop/electron/session', specifier.slice(5).replace(/^\//, ''))
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    target = path.resolve(path.dirname(filename), specifier)
  } else if (specifier.startsWith('/apps/desktop/electron/')) {
    target = path.resolve(root, specifier.slice(1))
  }
  if (target && path.relative(root, target).startsWith(`apps/desktop/electron${path.sep}`)) return target
  return undefined
}

function movedForwarder(node, filename) {
  const target = moduleName(node)
  if (!target?.startsWith('./') && !target?.startsWith('../')) return false
  const stem = (name) => path.basename(name).replace(/\.[cm]?[jt]sx?$/, '')
  return stem(target) === stem(filename) && path.dirname(target) !== '.'
}

const syntaxChecks = [
  {
    name: 'test-tmp-path',
    files: tests,
    selector: String.raw`:matches(Literal[value=/^\u002Ftmp(\u002F|$)/],TemplateElement[value.cooked=/^\u002Ftmp(\u002F|$)/]:first-child)`,
  },
  { name: 'explicit-any', selector: `TSAnyKeyword:not(${castToAny})` },
  { name: 'cast-any', selector: castToAny },
  { name: 'double-assertion', selector: `${assertion} > ${assertion}.expression[typeAnnotation.type='TSUnknownKeyword']` },
  {
    name: 'renderer-main-import',
    files: renderer,
    selector: `:matches(${runtimeModule})`,
    include(node, filename) {
      const target = electronTarget(node, filename)
      return target && !/\.(?:json|css|svg|html|png|webp|txt)$/.test(target)
    },
  },
  {
    name: 'renderer-feed-config',
    files: renderer,
    selector: `:matches(${runtimeModule})`,
    include: (node, filename) => electronTarget(node, filename) === path.join(root, 'apps/desktop/electron/updateFeeds.json'),
  },
  { name: 'empty-catch', selector: 'CatchClause[body.body.length=0]' },
  {
    name: 'moved-forwarder',
    files: ['apps/**', 'packages/**'],
    selector: 'Program[body.length=1] > :matches(ExportNamedDeclaration,ExportAllDeclaration)[source.value]',
    include: movedForwarder,
  },
]

function syntaxRule(include) {
  if (!include) return restrictedSyntax
  return {
    meta: restrictedSyntax.meta,
    create(context) {
      const listener = restrictedSyntax.create(context)
      const filename = context.getFilename()
      return Object.fromEntries(Object.entries(listener).map(([selector, visit]) => [
        selector,
        (node) => { if (include(node, filename)) visit(node) },
      ]))
    },
  }
}

const definitions = Object.fromEntries(syntaxChecks.map(({ name, include }) => [name, syntaxRule(include)]))
definitions.complexity = coreRules.get('complexity')
const extraRules = { [`${prefix}complexity`]: ['error', 19] }
const overrides = []
for (const { name, files, selector } of syntaxChecks) {
  const rules = { [`${prefix}${name}`]: ['error', { selector, message: name }] }
  if (files) overrides.push({ files, rules })
  else Object.assign(extraRules, rules)
}

const engine = new ESLint({
  cwd: root,
  overrideConfig: { plugins: ['gugu-ast'], rules: extraRules, overrides },
  plugins: { 'gugu-ast': { rules: definitions } },
  reportUnusedDisableDirectives: 'error',
})

function extract(results) {
  const counts = new Map()
  const hits = []
  const ordinary = []
  for (const result of results) {
    const file = path.relative(root, result.filePath).split(path.sep).join('/')
    const messages = []
    for (const message of result.messages) {
      if (!message.ruleId?.startsWith(prefix)) {
        messages.push(message)
        continue
      }
      const rule = message.ruleId.slice(prefix.length)
      const key = `${rule}\t${file}`
      let entry = counts.get(key)
      if (!entry) {
        entry = { rule, file, count: 0 }
        counts.set(key, entry)
      }
      entry.count++
      hits.push({ rule, file, line: message.line, column: message.column, message: message.message })
    }
    if (messages.length) ordinary.push({
      ...result,
      messages,
      errorCount: messages.filter(({ severity }) => severity === 2).length,
      warningCount: messages.filter(({ severity }) => severity === 1).length,
    })
  }
  return { entries: [...counts.values()].sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file)), hits, ordinary }
}

function compare(entries, baseline) {
  const keyOf = ({ rule, file }) => `${rule}\t${file}`
  const current = new Map(entries.map((entry) => [keyOf(entry), entry.count]))
  const expected = new Map(baseline.map((entry) => [keyOf(entry), entry.count]))
  const newDebt = entries.filter((entry) => entry.rule !== 'moved-forwarder' && entry.count > (expected.get(keyOf(entry)) ?? 0))
  const stale = baseline.filter((entry) => entry.rule !== 'moved-forwarder' && entry.count > (current.get(keyOf(entry)) ?? 0))
  return { newDebt, stale }
}

const [flag, output, ...requested] = process.argv.slice(2)
const collecting = flag === '--collect'
const pruning = flag === '--prune'
if ((collecting && !output) || (!collecting && !pruning && flag)) throw new Error('Usage: ast-rule-draft.mjs [--collect <report.json> [files...] | --prune]')
const tracked = collecting && requested.length ? requested : execFileSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
}).split('\0').filter((file) => extensions.has(path.extname(file)))

const usable = await Promise.all(tracked.map(async (file) => (await engine.isPathIgnored(file)) ? null : file))
const results = await engine.lintFiles(usable.filter(Boolean))
const { entries, hits, ordinary } = extract(results)
if (ordinary.length) {
  const formatter = await engine.loadFormatter('stylish')
  process.stdout.write(formatter.format(ordinary))
  process.exitCode = 1
}

if (collecting) {
  writeFileSync(output, `${JSON.stringify({ scanned: results.length, entries, hits }, null, 2)}\n`)
  console.log(`AST draft: ${hits.length} matches, ${entries.length} rule/file pairs across ${results.length} files`)
} else {
  const baselineFile = process.env.GUGU_AST_BASELINE || defaultBaseline
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'))
  const { newDebt, stale } = compare(entries, baseline)
  for (const { rule, file, count } of newDebt) console.error(`NEW ${rule} ${file} count=${count}`)
  if (newDebt.length) process.exitCode = 1
  if (stale.length && !pruning) {
    for (const { rule, file } of stale) console.error(`STALE ${rule} ${file}`)
    process.exitCode = 1
  }
  if (pruning && !process.exitCode) {
    const remaining = entries.filter(({ rule }) => rule !== 'moved-forwarder')
    writeFileSync(baselineFile, `${JSON.stringify(remaining, null, 2)}\n`)
  }
  console.log(`AST draft: ${hits.length} matches, ${newDebt.length} new and ${stale.length} stale rule/file pairs`)
}
