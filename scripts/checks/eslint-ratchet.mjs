import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import eslint from 'eslint'
import { compareCountBaseline, readCountBaseline, ruleCountKey, validateCountBaseline, writeCountBaseline } from './count-baseline.mts'
import { isRatcheted, ratchetRules, sourceRules } from './eslint-ast-rules.mjs'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const baselineName = 'scripts/checks/eslint-ast-baseline.json'
const rulePrefix = 'gugu-ast/'
const extensions = ['.ts', '.tsx', '.js', '.cjs', '.mjs', '.mts']

function astRule({ ruleId, messageId }) {
  if (ruleId === rulePrefix + 'complexity') return 'complexity'
  if (ruleId === rulePrefix + 'syntax') return messageId
}

function astResults(results) {
  const counts = new Map()
  const blocked = []
  const lint = []
  const files = new Set()
  for (const result of results) {
    const file = relative(root, result.filePath).split(sep).join('/')
    files.add(file)
    const ordinary = []
    // Inline disables keep their normal ESLint behavior and may not hide ratchet hits.
    for (const message of [...result.messages, ...(result.suppressedMessages ?? [])]) {
      const rule = astRule(message)
      if (rule) {
        if (!isRatcheted(rule, file)) blocked.push(`${file}:${message.line}: ${rule}: ${message.message}`)
        else {
          const key = ruleCountKey({ rule, file })
          const entry = counts.get(key) ?? { rule, file, count: 0 }
          entry.count++
          counts.set(key, entry)
        }
      } else if (!message.suppressions) ordinary.push(message)
    }
    if (!ordinary.length) continue
    const errorCount = ordinary.filter(message => message.severity === 2).length
    lint.push({ ...result, messages: ordinary, errorCount, warningCount: ordinary.length - errorCount })
  }
  return { entries: [...counts.values()].sort((a, b) => ruleCountKey(a).localeCompare(ruleCountKey(b))), blocked, lint, files }
}

const increased = entry => `${entry.file}: ${entry.rule} ${entry.baselineCount} -> ${entry.count}`
const decreased = entry => `Warning: ${entry.file}: ${entry.rule} ${entry.count} -> ${entry.actualCount}; run node scripts/checks/eslint-cached.mts prune`

function carryRenamedBaseline(ref, baseline) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  if (!ref || !git(['ls-tree', '--full-tree', ref, '--', baselineName]).trim()) return baseline
  const names = git(['diff', '--name-status', '-z', '-M', '--diff-filter=R', ref, '--']).split('\0')
  const moved = new Map()
  for (let i = 1; i < names.length; i += 3) moved.set(names[i], names[i + 1])
  const carry = entries => entries.map(entry => ({ ...entry, file: moved.get(entry.file) ?? entry.file }))
  const base = validateCountBaseline(JSON.parse(git(['show', `${ref}:${baselineName}`])), baselineName, ratchetRules)
  const current = moved.size ? validateCountBaseline(carry(baseline), baselineName, ratchetRules) : baseline
  const { added } = compareCountBaseline(current, carry(base), ruleCountKey)
  if (added.length) throw new Error(`The baseline can only shrink:\n${added.map(increased).join('\n')}`)
  return current
}

function parseCommand(argv) {
  const mode = ['check', 'prune', 'init'].includes(argv[0]) ? argv.shift() : 'check'
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      ext: { type: 'string', multiple: true },
      cache: { type: 'boolean' },
      'cache-strategy': { type: 'string' },
      'cache-location': { type: 'string' },
      'report-unused-disable-directives': { type: 'boolean' },
      'max-warnings': { type: 'string', default: '0' },
      fix: { type: 'boolean' },
    },
  })
  const targets = positionals.length ? positionals : ['.']
  const full = targets.length === 1 && targets[0] === '.'
  if (mode !== 'check' && !full) throw new Error(`${mode} requires the whole repository`)
  return { mode, values, targets, full }
}

async function lintFiles(targets, values) {
  // A local plugin's implementation is not part of ESLint's config hash.
  const ruleVersion = createHash('sha256').update(readFileSync(new URL('./eslint-ast-rules.mjs', import.meta.url))).digest('hex')
  const engine = new eslint.ESLint({
    cwd: root,
    plugins: { 'gugu-ast': { rules: sourceRules } },
    overrideConfig: {
      plugins: ['gugu-ast'],
      settings: { guguAstRuleVersion: ruleVersion },
      rules: { 'gugu-ast/syntax': 'error', 'gugu-ast/complexity': ['error', 19] },
    },
    extensions: values.ext?.flatMap(value => value.split(',')) ?? extensions,
    cache: values.cache,
    cacheLocation: values['cache-location'],
    cacheStrategy: values['cache-strategy'],
    fix: values.fix,
    reportUnusedDisableDirectives: values['report-unused-disable-directives'] ? 'error' : undefined,
  })
  const results = await engine.lintFiles(targets)
  if (values.fix) await eslint.ESLint.outputFixes(results)
  const { lint, ...ratchet } = astResults(results)
  if (lint.length) console.log((await engine.loadFormatter('stylish')).format(lint))
  const warnings = lint.reduce((sum, result) => sum + result.warningCount, 0)
  const maxWarnings = Number(values['max-warnings'])
  const lintFailed = lint.some(result => result.errorCount > 0) || (maxWarnings >= 0 && warnings > maxWarnings)
  return { ...ratchet, lintFailed }
}

async function main(argv) {
  const { mode, values, targets, full } = parseCommand(argv)
  const baselinePath = join(root, baselineName)
  if (mode === 'init' && existsSync(baselinePath)) throw new Error(`${baselineName} already exists; use prune`)
  const baseline = mode === 'init' ? [] : carryRenamedBaseline(
    process.env.GUGU_ESLINT_BASE_REF, readCountBaseline(baselineName, root, ratchetRules),
  )

  const { entries, blocked, files, lintFailed } = await lintFiles(targets, values)
  const { added, stale } = compareCountBaseline(entries, full ? baseline : baseline.filter(entry => files.has(entry.file)), ruleCountKey)
  const failures = mode === 'init' ? blocked : [...blocked, ...added.map(increased)]
  if (mode === 'check' && stale.length) console.warn(stale.map(decreased).join('\n'))
  if (failures.length) console.error(failures.join('\n'))
  if (lintFailed || failures.length) process.exitCode = 1
  else if (mode !== 'check') {
    writeCountBaseline(baselinePath, entries)
    console.log(`Updated ${baselineName}`)
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 2
})
