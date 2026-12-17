import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// @@@optional-service-gates - Edge Functions only the official installation runs. A community backend answers
// `public.capabilities()` without them, so every client call site that reaches one must sit behind that capability
// (docs/guides/optional-cloud-services.md). Judged per call site, in every client language: a new site, a second site in
// a known file or a function name built at run time fails here until it is listed below with its gate.
const OFFICIAL_FUNCTIONS = ['account-deletion', 'account-migration', 'cloud-computer', 'dashboard-handoff', 'model-access', 'pay-create', 'pay-notify', 'pay-return',
  'public-model-pricing', 'team-billing', 'team-generate']

const names = OFFICIAL_FUNCTIONS.join('|')
/** What makes a line a call site: an official function named as a whole string or a path, or a function chosen at run time. */
const SITE_RULES = [
  new RegExp(`(['"\`])(${names})\\1`), // the bare name: functions.invoke('model-access'), endpoint: 'team-billing'
  new RegExp(`functions/v1/(${names})\\b`), // a path that names it
  /\bfunctions\s*\??\.\s*invoke\(\s*(?!['"`])/, // invoke with a computed name, optional chaining included
  /functions\/v1(?!\/[a-z])/, // a path whose function is appended at run time
  /\.functions\b(?!\s*\??\.\s*invoke\b)/, // the functions client handed on under another name (const fns = client.functions)
  /\{[^}]*\bfunctions\b[^}]*\}\s*=/, // ... or destructured out of a client
]
// Beyond this check: a path assembled from pieces that are each not a function path ('/functions' + '/v1/x'), a check
// whose result is dropped, and a functions client reached by bracket access (client['functions']) or reflection
// (Reflect.get(client, 'functions')), and lines comment stripping misreads (continuation lines of a multi-line template
// literal, a regex literal holding a quote or a comment marker). Review catches those; the check does not.
const SOURCE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|swift|kt|java)$/
const SKIPPED_DIRS = new Set(['node_modules', 'tests', '__tests__', 'test', 'androidTest', 'build', 'dist', 'Pods', 'DerivedData'])

type Site = { file: string; line: number; text: string }
type Gate =
  /** Checked in the same file, within `within` lines above the site (the function that makes the call). */
  | { capability: string; check: string; within: number }
  /** Checked elsewhere: the only way to reach this site passes `check` in `in`. */
  | { capability: string; check: string; in: string; why: string }
  | { pending: string }
  | { notCall: string }
/** One listed site: the file, a piece of its line, and how many lines of that file carry it. */
type Entry = { file: string; text: string; count?: number; gate: Gate }

const ACCOUNT_DELETION = 'Account deletion moves into the community backend in a separate backend change; this site then needs no gate'
const PHONE_AGENTS = 'Phone agents run only on official models; the phone host must wait for capabilities before it starts (follows separately)'
const SITES: Entry[] = [
  { file: 'apps/desktop/src/lib/session/openDashboard.ts', text: "functions.invoke('dashboard-handoff'",
    gate: { capability: 'billing', check: "billingLinksAvailable(billing = hasCapability('billing'))", in: 'apps/desktop/src/lib/session/appLinks.ts',
      why: 'openDashboard checks billingLinksAvailable before reserving the tab or asking for a handoff' } },
  { file: 'apps/desktop/electron/model-access.ts', text: '/functions/v1/model-access`',
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 3 } },
  { file: 'apps/desktop/electron/model-access.ts', text: "createLogger('model-access')", gate: { notCall: 'logger name' } },
  { file: 'apps/desktop/src/lib/agents/agentModelSelection.ts', text: "functions.invoke('model-access'",
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 2 } },
  { file: 'apps/desktop/src/lib/voice/voice-access.ts', text: '/functions/v1/model-access`',
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 8 } },
  { file: 'apps/desktop/electron/team-model-funding.ts', text: '/functions/v1/team-billing?action=context`',
    gate: { capability: 'billing', check: "await capabilityOffered('billing')", within: 2 } },
  { file: 'apps/desktop/electron/mcp/gugu-team-tools.ts', text: "endpoint !== 'team-billing'", gate: { notCall: 'refuses every other endpoint' } },
  { file: 'apps/desktop/electron/mcp/gugu-team-tools.ts', text: '/functions/v1/team-billing?',
    gate: { capability: 'team_org', check: "await capabilityOffered('team_org')", within: 12 } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: 'dataClient.functions.invoke(name',
    gate: { capability: 'team_org', check: "endpoint === 'team-billing' && !await capabilityOffered('team_org')", within: 25 } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: "if (endpoint === 'team-billing' && !await capabilityOffered('team_org'))", gate: { notCall: 'the check itself' } },
  { file: 'apps/desktop/src/session/shared/team/api.ts', text: "endpoint: 'team-accounts' | 'team-billing'", gate: { notCall: 'the transport type' } },
  { file: 'apps/desktop/src/session/shared/team/api.ts', text: "call({ endpoint: 'team-billing'",
    gate: { capability: 'team_org', check: "endpoint === 'team-billing' && !await capabilityOffered('team_org')", in: 'apps/desktop/src/features/team/runtime.ts',
      why: 'goes out through a TeamTransport: the app transport (checked there) or the agent read tools (gugu-team-tools.ts, listed above)' } },
  { file: 'apps/desktop/electron/team-payment-checkout.ts', text: '/functions/v1/pay-create`',
    gate: { capability: 'billing', check: "await capabilityOffered('billing')", within: 5 } },
  { file: 'apps/desktop/src/features/team/accountMigration.ts', text: "functions.invoke('account-migration'",
    gate: { capability: 'team_org', check: "await capabilityOffered('team_org')", within: 2 } },
  { file: 'packages/core/src/cloud/cloudComputer.ts', text: '/functions/v1/cloud-computer`',
    gate: { capability: 'cloud_computer', check: 'if (!input.enabled) return null', within: 5 } },
  { file: 'packages/core/src/shared/serverClock.ts', text: "'/functions/v1/'", gate: { notCall: 'paths whose answers sample the server clock' } },
  { file: 'apps/desktop/electron/cross-machine-host.ts', text: "createLogger('cloud-computer')", count: 2, gate: { notCall: 'logger name' } },
  { file: 'apps/desktop/src/lib/devices/cloudComputer.ts', text: "rendererLogger('cloud-computer')", gate: { notCall: 'logger name' } },
  { file: 'apps/desktop/src/session/renderer/features/sessions/pane-empty-state.tsx', text: "'cloud-computer'", count: 4,
    gate: { notCall: 'a reason a remote workspace is limited' } },
  { file: 'apps/desktop/electron/account-closure/v2-http.ts', text: "'/functions/v1/account-deletion/v2/' + route", gate: { pending: ACCOUNT_DELETION } },
  { file: 'apps/mobile/android/app/src/main/java/app/gugu/chat/AccountClosureHttp.java', text: '"/functions/v1/account-deletion/v2/" + route',
    gate: { pending: ACCOUNT_DELETION } },
  { file: 'apps/mobile/runtime/phone-agent-cloud.mjs', text: '/functions/v1/model-access`', gate: { pending: PHONE_AGENTS } },
  { file: 'apps/mobile/runtime/phone-agent-network.mjs', text: "'/functions/v1/model-access'", gate: { notCall: 'classifies a request for its log' } },
  { file: 'apps/mobile/runtime/phone-agent-network.mjs', text: "`model-access.${body.action}` : 'model-access'", gate: { notCall: 'log label' } },
  { file: 'apps/mobile/ios/Host/GuguIOSCloudBroker.swift', text: 'path: "functions/v1/model-access"', gate: { pending: PHONE_AGENTS } },
  { file: 'apps/mobile/ios/Host/GuguIOSRetirementAuthorization.swift', text: 'var path = "functions/v1/model-access"',
    gate: { pending: `${PHONE_AGENTS}; retiring a phone agent revokes what that host was issued` } },
]

const root = fileURLToPath(new URL('../../../', import.meta.url))

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith('.') || entry.name.endsWith('Tests')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, out)
    else if (SOURCE.test(entry.name) && !/\.(test|spec)\./.test(entry.name) && !/Tests?\.(swift|kt|java)$/.test(entry.name)) out.push(path)
  }
  return out
}

/**
 * The file's lines with comments blanked: `//` to the end of a line and `/* ... *\/` blocks (across lines), outside string
 * and template literals. Comments never make a call site, and never count as a check.
 */
function code(text: string): string[] {
  let block = false
  return text.split('\n').map(line => {
    let out = '', quote: string | null = null
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!, next = line[i + 1]
      if (block) {
        if (c === '*' && next === '/') { block = false; i++ }
        continue
      }
      if (quote) {
        out += c
        if (c === '\\') { out += next ?? ''; i++ } else if (c === quote) quote = null
        continue
      }
      if (c === '/' && next === '/') break
      if (c === '/' && next === '*') { block = true; i++; continue }
      if (c === "'" || c === '"' || c === '`') quote = c
      out += c
    }
    return out
  })
}

function callSites(files: { file: string; text: string }[]): Site[] {
  return files.flatMap(({ file, text }) => code(text).flatMap((line, index) =>
    SITE_RULES.some(rule => rule.test(line)) ? [{ file, line: index + 1, text: line }] : []))
}

/** Every finding: a site no entry lists, an entry whose count is off, a gate that does not check its capability. */
function gateFindings(sites: Site[], read: (file: string) => string): string[] {
  const findings: string[] = []
  const claimed = new Map<Entry, Site[]>(SITES.map(entry => [entry, []]))
  for (const site of sites) {
    const owners = SITES.filter(entry => entry.file === site.file && site.text.includes(entry.text))
    if (owners.length !== 1) findings.push(`${site.file}:${site.line}: ${owners.length ? 'listed twice' : 'not listed'}: ${site.text.trim()}`)
    else claimed.get(owners[0]!)!.push(site)
  }
  for (const [entry, found] of claimed) {
    if (found.length !== (entry.count ?? 1)) findings.push(`${entry.file}: ${found.length} sites carry "${entry.text}", listed ${entry.count ?? 1}`)
    const gate = entry.gate
    if ('pending' in gate || 'notCall' in gate) continue
    if (!gate.check.includes(`'${gate.capability}'`) && gate.capability !== 'cloud_computer') {
      findings.push(`${entry.file}: the check for "${entry.text}" does not name '${gate.capability}'`)
    }
    if ('in' in gate) {
      if (!code(read(gate.in)).join('\n').includes(gate.check)) findings.push(`${entry.file}: ${gate.in} has no ${gate.check} (${gate.why})`)
      continue
    }
    const lines = code(read(entry.file))
    for (const site of found) {
      const above = lines.slice(Math.max(0, site.line - 1 - gate.within), site.line - 1).join('\n')
      if (!above.includes(gate.check)) findings.push(`${site.file}:${site.line}: no ${gate.check} in the ${gate.within} lines above`)
    }
  }
  return findings
}

const read = (file: string) => readFileSync(join(root, file), 'utf8')
const clientFiles = () => ['apps', 'packages'].flatMap(dir => sources(join(root, dir)))
  .map(path => relative(root, path).split('\\').join('/'))
  .map(file => ({ file, text: read(file) }))

describe('official-only Edge Function calls', () => {
  const files = clientFiles()

  it('every call site is listed with its capability check', () => {
    expect(gateFindings(callSites(files), read)).toEqual([])
  })

  it('is judged per call site, in every client language', () => {
    // A probe adds a file, or replaces a listed file with its text plus one more call.
    const findingsWith = (probe: { file: string; text: string }) => gateFindings(
      callSites([...files.filter(file => file.file !== probe.file), probe]),
      file => file === probe.file ? probe.text : read(file))
    const modelAccess = 'apps/desktop/electron/model-access.ts'
    const probes = {
      'new TypeScript file': { file: 'apps/desktop/src/probe.ts', text: "await fetch(`${url}/functions/v1/pay-create`)" },
      'name built at run time': { file: 'apps/desktop/src/probe.ts', text: "const name = ['pay', 'create'].join('-')\nawait dataClient.functions.invoke(name)" },
      'second site in a listed file': { file: modelAccess, text: `${read(modelAccess)}\nawait fetch(\`\${url}/functions/v1/model-access\`)\n` },
      'check removed from a listed site': { file: modelAccess,
        text: read(modelAccess).replace("if (!await capabilityOffered('platform_models')) throw", 'if (signal?.aborted) throw') },
      'check commented out': { file: modelAccess,
        text: read(modelAccess).replace("if (!await capabilityOffered('platform_models')) throw", "// if (!await capabilityOffered('platform_models')) throw") },
      'check only in a trailing comment': { file: modelAccess,
        text: read(modelAccess).replace("if (!await capabilityOffered('platform_models')) throw", "signal?.throwIfAborted() // if (!await capabilityOffered('platform_models')) throw") },
      'check inside a block comment': { file: modelAccess,
        text: read(modelAccess).replace("if (!await capabilityOffered('platform_models')) throw", "/*\n  if (!await capabilityOffered('platform_models')) throw */ throw") },
      'optional chaining with a computed name': { file: 'apps/desktop/src/probe.ts', text: 'await client.functions?.invoke(fn)' },
      'functions client under another name': { file: 'apps/desktop/src/probe.ts', text: 'const fns = dataClient.functions\nawait fns.invoke(fn)' },
      'functions client destructured': { file: 'apps/desktop/src/probe.ts', text: 'const { functions } = dataClient\nawait functions.invoke(fn)' },
      'Swift file': { file: 'apps/mobile/ios/Host/Probe.swift', text: 'request(path: "functions/v1/pay-create")' },
      'JavaScript file': { file: 'apps/mobile/runtime/probe.js', text: "await fetch(url + '/functions/v1/pay-create')" },
      'Kotlin path built at run time': { file: 'apps/mobile/android/Probe.kt', text: 'val url = "$base/functions/v1/$name"' },
    }
    for (const [what, probe] of Object.entries(probes)) expect(findingsWith(probe), what).not.toEqual([])
  })

  it('every cloud computer address is built from the installation capability', () => {
    const builders = files.filter(({ file, text }) => text.includes('cloudComputerBaseUrl({') && !file.endsWith('cloudComputer.ts'))
    expect(builders.length).toBeGreaterThan(0)
    for (const { file, text } of builders) {
      const calls = text.split('cloudComputerBaseUrl({').slice(1).map(rest => rest.slice(0, 200))
      for (const call of calls) {
        expect(/enabled:\s*(cloudComputerEnabled\(\)|await capabilityOffered\('cloud_computer'\))/.test(call), `${file}: ${call.slice(0, 80)}`).toBe(true)
      }
    }
  })
})
