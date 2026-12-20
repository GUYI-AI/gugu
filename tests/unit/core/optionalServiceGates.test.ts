import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// @@@optional-service-gates - Edge Functions only the official installation runs. A community backend answers
// `public.capabilities()` without them, so every client call site that reaches one must sit behind that capability
// (docs/guides/optional-cloud-services.md). Judged per call site, in every client language: a new site, a second site in
// a known file or a function name built at run time fails here until it is listed below with its gate.
const OFFICIAL_FUNCTIONS = ['account-migration', 'cloud-computer', 'dashboard-handoff', 'model-access', 'pay-create', 'pay-notify', 'pay-return',
  'public-model-pricing', 'team-accounts', 'team-billing', 'team-generate']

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
const SKIPPED_DIRS = new Set(['node_modules', 'tests', '__tests__', 'test', 'androidTest', 'build', 'dist', 'dist-electron', 'Pods', 'DerivedData'])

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

const TEAM_CHECK = "if (!await capabilityOffered('team_org')) throw new TeamApiError("
// The iOS broker's one gate: platformModels is offered("platform_models"); model access and lease issue ask it first.
const IOS_PLATFORM_MODELS = { capability: 'platform_models', in: 'apps/mobile/ios/Host/GuguIOSCloudBroker.swift',
  check: 'func platformModels(completion: @escaping (Result<Void, Error>) -> Void) {\n        offered("platform_models")' }
const SITES: Entry[] = [
  { file: 'apps/desktop/src/lib/session/openDashboard.ts', text: "functions.invoke('dashboard-handoff'",
    gate: { capability: 'billing', check: "observedCapability('billing')", in: 'apps/desktop/src/lib/session/appLinks.ts',
      why: 'openDashboard checks billingLinksAvailable before reserving the tab or asking for a handoff' } },
  { file: 'apps/desktop/electron/model-access.ts', text: '/functions/v1/model-access`',
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 3 } },
  { file: 'apps/desktop/electron/model-access.ts', text: "createLogger('model-access')", gate: { notCall: 'logger name' } },
  { file: 'apps/desktop/src/lib/agents/agentModelSelection.ts', text: "functions.invoke('model-access'",
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 2 } },
  { file: 'apps/desktop/src/lib/voice/voice-access.ts', text: '/functions/v1/model-access`',
    gate: { capability: 'platform_models', check: "await capabilityOffered('platform_models')", within: 8 } },
  { file: 'apps/desktop/electron/team-model-funding.ts', text: '/functions/v1/team-billing?action=context`',
    gate: { capability: 'team_org', check: "await capabilityOffered('team_org')", within: 2 } },
  { file: 'apps/desktop/electron/mcp/gugu-team-tools.ts', text: "endpoint !== 'team-billing'", gate: { notCall: 'refuses every other endpoint' } },
  { file: 'apps/desktop/electron/mcp/gugu-team-tools.ts', text: '/functions/v1/team-billing?',
    gate: { capability: 'team_org', check: "await capabilityOffered('team_org')", within: 12 } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: 'dataClient.functions.invoke(name',
    gate: { capability: 'team_org', check: TEAM_CHECK, within: 12 } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: "throw new TeamApiError(endpoint === 'team-billing'", gate: { notCall: 'the check itself' } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: '/functions/v1/team-accounts`',
    gate: { capability: 'team_org', check: TEAM_CHECK, in: 'apps/desktop/src/features/team/runtime.ts',
      why: 'publicTeamAccounts is reached only from teamHttpTransport, after the check' } },
  { file: 'apps/desktop/src/features/team/runtime.ts', text: "if (endpoint === 'team-accounts' && PUBLIC_ACTIONS.has(action))", gate: { notCall: 'routes after the check' } },
  { file: 'apps/desktop/src/session/shared/team/api.ts', text: "endpoint: 'team-accounts' | 'team-billing'", gate: { notCall: 'the transport type' } },
  { file: 'apps/desktop/src/session/shared/team/api.ts', text: "call({ endpoint: 'team-accounts'", count: 4,
    gate: { capability: 'team_org', check: TEAM_CHECK, in: 'apps/desktop/src/features/team/runtime.ts',
      why: 'goes out through the app TeamTransport (the agent read tools refuse every endpoint but team-billing)' } },
  { file: 'apps/desktop/src/session/shared/team/api.ts', text: "call({ endpoint: 'team-billing'",
    gate: { capability: 'team_org', check: TEAM_CHECK, in: 'apps/desktop/src/features/team/runtime.ts',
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
  { file: 'apps/mobile/runtime/phone-agent-cloud.mjs', text: '/functions/v1/model-access`',
    gate: { capability: 'platform_models', check: "if (!await offered('platform_models')) throw", within: 2 } },
  { file: 'apps/mobile/runtime/phone-agent-network.mjs', text: "'/functions/v1/model-access'", gate: { notCall: 'classifies a request for its log' } },
  { file: 'apps/mobile/runtime/phone-agent-network.mjs', text: "`model-access.${body.action}` : 'model-access'", gate: { notCall: 'log label' } },
  { file: 'apps/mobile/ios/Host/GuguIOSCloudBroker.swift', text: 'path: "functions/v1/model-access"',
    gate: { ...IOS_PLATFORM_MODELS, why: 'modelAccess sends only from inside platformModels\'s success' } },
  { file: 'apps/mobile/ios/Host/GuguIOSRetirementAuthorization.swift', text: 'var path = "functions/v1/model-access"',
    gate: { ...IOS_PLATFORM_MODELS,
      why: 'retirement checkpoints or revokes only leases in its ledger, which the broker issued after that check' } },
]

// @@@document-service-gates - The collaborative document service (`/files/`) runs only where the installation names
// `collab_files`. A live document is granted to a page only after that check, and every connection to the service
// carries such a grant. A document's text is read through the attachments function (`file-download`), which asks the
// service only where the installation runs it: no client site reads text from the service itself.
const DOCUMENT_SERVICE_RULES = [/gugu-files\.v1|\bfilesUrl\b|GUGU_FILES_URL|[fF]ileServiceUrl|\bserviceUrl\(/]
const LIVE_GATE = { capability: 'collab_files', check: "await capabilityOffered('collab_files')", in: 'apps/desktop/src/session/shared/extensions/app-files-core.ts' }
const DOCUMENT_SERVICE_SITES: Entry[] = [
  { file: 'apps/desktop/src/session/shared/extensions/file-sync-core.ts', text: 'serviceUrl(): string', gate: { notCall: 'the platform type' } },
  { file: 'apps/desktop/src/session/shared/extensions/file-sync-core.ts', text: "SUBPROTOCOL = 'gugu-files.v1'", gate: { notCall: 'the protocol name' } },
  { file: 'apps/desktop/src/session/shared/extensions/file-sync-core.ts', text: 'relay.platform.serviceUrl()',
    gate: { ...LIVE_GATE, why: 'a page gets its socket to the service only after a successful open; openLiveAppFile opens a document, and prepareAppFileOpening warms its connection, only after the check' } },
  { file: 'apps/desktop/electron/session/main/core/apps/file-sync.ts', text: 'export function fileServiceUrl()', gate: { notCall: 'the address' } },
  { file: 'apps/desktop/electron/session/main/core/apps/file-sync.ts', text: 'process.env.GUGU_FILES_URL', gate: { notCall: 'the address' } },
  { file: 'apps/desktop/electron/session/main/core/apps/file-sync.ts', text: 'serviceUrl: () => webSocketUrl(fileServiceUrl())',
    gate: { ...LIVE_GATE, why: 'the desktop relay platform: connects only through file-sync-core' } },
  { file: 'apps/desktop/src/lib/messages/chatFolder.ts', text: 'export function rendererFileServiceUrl()', gate: { notCall: 'the address' } },
  { file: 'apps/desktop/src/lib/messages/chatFolder.ts', text: 'import.meta.env.VITE_GUGU_FILES_URL', gate: { notCall: 'the address' } },
  { file: 'apps/desktop/src/components/appSlot/phoneHostState.ts', text: "import { rendererFileServiceUrl }", gate: { notCall: 'import' } },
  { file: 'apps/desktop/src/components/appSlot/phoneHostState.ts', text: 'serviceUrl: () => webSocketUrl(rendererFileServiceUrl())',
    gate: { ...LIVE_GATE, why: 'the phone relay platform: connects only through file-sync-core' } },
]

// @@@official-data-gates - Official-only RPCs and tables: team organization (`team_*`), mobile push (`mobile_push_*`),
// feedback (`identity.feedback`, `feedback-screenshots`) and the whole billing schema. A community backend has none of
// them, so every client site that reaches one sits behind its capability, like the Edge Functions above. Billing is
// reached by selecting its PostgREST profile, so the rules find every way to select it: `.schema('billing')`, a
// `schema: 'billing'` client option, an Accept-Profile/Content-Profile header naming it (a header object, setHeader,
// Swift setValue) and the profile argument of the agent tools' REST helpers. The one listed site is billingSchema,
// which refuses before selecting; every billing request goes through it (@@@billing-transport-gate).
// Beyond these rules: a profile name assembled at run time ('bil' + 'ling') or held in a variable first, and a selection
// split across lines (`.schema(` on one line, `'billing'` on the next): sites are matched line by line. Review catches those.
// The RPC callback's own check, joined to the call it guards: the transport's check above it must not satisfy it.
const TEAM_RPC_CHECK = "if (!await capabilityOffered('team_org')) throw new TeamApiError('team_unavailable')\n  const { data, error } = await dataClient.schema(TEAM_RPC_SCHEMA).rpc(name, args)"
const BILLING = `['"\`]billing['"\`]`
const DATA_RULES = [/\brpc\(\s*['"`]team_/, /rest\/v1\/rpc\/team_/, /mobile_push_(register|revoke|close_installation)/,
  /\.from\(\s*['"`]feedback['"`]\s*\)/, /feedback-screenshots/,
  new RegExp(`\\bschema\\s*\\(\\s*${BILLING}`), // .schema('billing'), template literal included
  new RegExp(`\\bschema['"\`]?\\s*:\\s*${BILLING}`), // schema: 'billing', quoted key included
  new RegExp(`(accept|content)-profile['"\`]?\\]?\\s*[:,=]\\s*${BILLING}`, 'i'), // { 'Content-Profile': 'billing' }, setHeader('Accept-Profile', 'billing'), h['Accept-Profile'] = 'billing'
  new RegExp(`${BILLING}\\s*,\\s*forHTTPHeaderField:\\s*"(Accept|Content)-Profile"`, 'i'), // Swift setValue("billing", forHTTPHeaderField: "Content-Profile")
  new RegExp(`\\brest(Get|Rpc|Insert|Patch|Headers)\\b[^\\n]*${BILLING}`), // restRpc(name, body, 'billing') in the agent tools
  new RegExp(`\\bprofile\\s*[:=]\\s*${BILLING}`), // profile = 'billing'
]
const IOS_PUSH = { capability: 'mobile_push', check: 'contains("mobile_push")', in: 'apps/mobile/ios/OwnerSession/GuguIOSPushTransport.swift',
  why: 'iOS push starts only when App sees mobile_push, and cold-launch retirement asks mobilePushOffered() first' }
const FEEDBACK = { capability: 'feedback', check: "if (!await capabilityOffered('feedback'))", in: 'apps/desktop/src/lib/diagnostics/feedback.ts' }
const DATA_SITES: Entry[] = [
  { file: 'packages/core/src/cloud/billingSchema.ts', text: "return client.schema('billing')",
    gate: { capability: 'billing', check: "if (!await capabilityOffered('billing')) throw new BillingNotOfferedError()", within: 1 } },
  { file: 'apps/desktop/src/session/shared/team/organization.ts', text: "await rpc('team_", count: 9,
    gate: { capability: 'team_org', check: TEAM_RPC_CHECK, in: 'apps/desktop/src/features/team/runtime.ts', why: 'the organization API calls the app RPC, which checks first' } },
  { file: 'apps/desktop/electron/mcp/gugu-team-tools.ts', text: '/rest/v1/rpc/team_', count: 3,
    gate: { capability: 'team_org', check: "if (!await capabilityOffered('team_org')) return null", in: 'apps/desktop/electron/mcp/gugu-team-tools.ts',
      why: 'the agent read tools are built only after that check' } },
  { file: 'apps/desktop/shared/team-realtime.ts', text: '/rest/v1/rpc/team_publish_realtime`',
    gate: { capability: 'team_org', check: "if (!await capabilityOffered('team_org')) throw refused('team_unavailable')", within: 2 } },
  { file: 'apps/desktop/src/mobile/android-push/startAndroidPush.ts', text: ".rpc('mobile_push_register'",
    gate: { capability: 'mobile_push', check: "useCapability('mobile_push')", in: 'apps/desktop/src/App.tsx', why: 'Android push starts only when App sees mobile_push' } },
  { file: 'apps/desktop/src/mobile/android-push/startAndroidPush.ts', text: ".rpc('mobile_push_revoke'",
    gate: { capability: 'mobile_push', check: "useCapability('mobile_push')", in: 'apps/desktop/src/App.tsx', why: 'Android push starts only when App sees mobile_push' } },
  { file: 'apps/desktop/src/mobile/android-push/startAndroidPush.ts', text: ".rpc('mobile_push_close_installation'",
    gate: { capability: 'mobile_push', check: "await capabilityOffered('mobile_push')", within: 4 } },
  { file: 'apps/mobile/ios/OwnerSession/GuguIOSPushTransport.swift', text: 'mobile_push_', count: 6, gate: IOS_PUSH },
  { file: 'apps/mobile/ios/OwnerSession/GuguIOSPushRetirement.swift', text: 'mobile_push_', count: 2, gate: IOS_PUSH },
  { file: 'apps/mobile/ios/PushNotifications/GuguPushNotificationsPlugin.swift', text: 'mobile_push_', gate: IOS_PUSH },
  { file: 'apps/mobile/ios/PushNotifications/Sources/GuguPushNotifications/GuguPushRPCProvider.swift', text: 'mobile_push_', count: 3, gate: IOS_PUSH },
  { file: 'apps/desktop/src/lib/diagnostics/feedback.ts', text: "identityDb.from('feedback')", gate: { ...FEEDBACK, why: 'submitFeedback asks requireFeedback first' } },
  { file: 'apps/desktop/src/lib/diagnostics/feedbackMedia.ts', text: "'feedback-screenshots'",
    gate: { ...FEEDBACK, why: 'the bucket is used only by the uploads in feedback.ts, after requireFeedback' } },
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

function callSites(files: { file: string; text: string }[], rules: RegExp[] = SITE_RULES): Site[] {
  return files.flatMap(({ file, text }) => code(text).flatMap((line, index) =>
    rules.some(rule => rule.test(line)) ? [{ file, line: index + 1, text: line }] : []))
}

/** Every finding: a site no entry lists, an entry whose count is off, a gate that does not check its capability. */
function gateFindings(sites: Site[], read: (file: string) => string, entries: Entry[] = SITES): string[] {
  const findings: string[] = []
  const claimed = new Map<Entry, Site[]>(entries.map(entry => [entry, []]))
  for (const site of sites) {
    const owners = entries.filter(entry => entry.file === site.file && site.text.includes(entry.text))
    if (owners.length !== 1) findings.push(`${site.file}:${site.line}: ${owners.length ? 'listed twice' : 'not listed'}: ${site.text.trim()}`)
    else claimed.get(owners[0]!)!.push(site)
  }
  for (const [entry, found] of claimed) {
    if (found.length !== (entry.count ?? 1)) findings.push(`${entry.file}: ${found.length} sites carry "${entry.text}", listed ${entry.count ?? 1}`)
    const gate = entry.gate
    if ('pending' in gate || 'notCall' in gate) continue
    if (!gate.check.includes(`'${gate.capability}'`) && !gate.check.includes(`"${gate.capability}"`) && gate.capability !== 'cloud_computer') {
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

describe('collaborative document service', () => {
  it('every site is listed, and live documents are granted only after the capability check', () => {
    expect(gateFindings(callSites(clientFiles(), DOCUMENT_SERVICE_RULES), read, DOCUMENT_SERVICE_SITES)).toEqual([])
  })

  it('finds a new connection, a direct text read and a removed check', () => {
    const core = 'apps/desktop/src/session/shared/extensions/app-files-core.ts'
    const text = 'apps/desktop/src/session/shared/extensions/chat-folder-text.ts'
    const probes = [
      { file: 'apps/desktop/src/probe.ts', text: "new WebSocket(url, ['gugu-files.v1'])" },
      { file: text, text: `${read(text)}\nawait fetch(\`\${rendererFileServiceUrl()}/\${itemId}\`)\n` },
      // Every check of it gone (opening a document, and preparing one): the gate is the check, wherever it stands.
      { file: core, text: read(core).replaceAll("!await capabilityOffered('collab_files')", 'false') },
    ]
    for (const probe of probes) {
      const files = [...clientFiles().filter(file => file.file !== probe.file), probe]
      expect(gateFindings(callSites(files, DOCUMENT_SERVICE_RULES), file => file === probe.file ? probe.text : read(file), DOCUMENT_SERVICE_SITES), probe.file).not.toEqual([])
    }
  })
})

describe('official-only RPCs and tables', () => {
  it('every site is listed with its capability check', () => {
    expect(gateFindings(callSites(clientFiles(), DATA_RULES), read, DATA_SITES)).toEqual([])
  })

  it('finds a new team RPC, push RPC and feedback write, a billing profile selected any way, and a removed check', () => {
    const gate = 'packages/core/src/cloud/billingSchema.ts'
    const probes = [
      { file: 'apps/desktop/src/probe.ts', text: "await dataClient.schema('billing').rpc('referral_me')" },
      { file: 'apps/desktop/src/probe.ts', text: 'await dataClient.schema(`billing`).from(\'user_credits\').select()' },
      { file: 'apps/desktop/src/probe.ts', text: "const client = createGuguSupabaseClient({ schema: 'billing', accessToken })" },
      { file: 'apps/desktop/src/probe.ts', text: "const client = createGuguSupabaseClient({ 'schema': 'billing', accessToken })" },
      { file: 'apps/desktop/src/probe.ts', text: "await fetch(`${url}/rest/v1/rpc/referral_me`, { headers: { 'Content-Profile': 'billing' } })" },
      { file: 'apps/desktop/src/probe.ts', text: "await dataClient.rpc('referral_me').setHeader('Accept-Profile', 'billing')" },
      { file: 'apps/desktop/src/probe.ts', text: "headers['Accept-Profile'] = 'billing'" },
      { file: 'apps/desktop/electron/mcp/probe.mjs', text: "await deps.restRpc('referral_me', {}, 'billing')" },
      { file: 'apps/desktop/electron/mcp/probe.mjs', text: "const profile = 'billing'" },
      { file: 'apps/mobile/ios/Host/Probe.swift', text: 'request.setValue("billing", forHTTPHeaderField: "Content-Profile")' },
      { file: 'apps/mobile/android/Probe.kt', text: 'request.header("Accept-Profile", "billing")' },
      { file: gate, text: `${read(gate)}\nexport const second = (client: Pick<SupabaseClient, 'schema'>) => client.schema('billing')\n` },
      { file: gate, text: read(gate).replace("if (!await capabilityOffered('billing')) throw new BillingNotOfferedError()", 'void 0') },
      { file: 'apps/desktop/src/probe.ts', text: "await rpc('team_org_tree', {})" },
      { file: 'apps/desktop/src/probe.ts', text: "await client.schema('identity').rpc('mobile_push_register', {})" },
      { file: 'apps/desktop/src/probe.ts', text: "await identityDb.from('feedback').insert({})" },
      { file: 'apps/desktop/src/features/team/runtime.ts', text: read('apps/desktop/src/features/team/runtime.ts')
        .replace("  if (!await capabilityOffered('team_org')) throw new TeamApiError('team_unavailable')\n", '') },
    ]
    for (const probe of probes) {
      const files = [...clientFiles().filter(file => file.file !== probe.file), probe]
      expect(gateFindings(callSites(files, DATA_RULES), file => file === probe.file ? probe.text : read(file), DATA_SITES), probe.text).not.toEqual([])
    }
  })
})
