import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// @@@optional-service-gates - Edge Functions only the official installation runs. A community backend answers
// `public.capabilities()` without them, so every client path that calls one must sit behind that capability
// (docs/guides/optional-cloud-services.md). A new call site fails here until it names its gate.
const OFFICIAL_FUNCTIONS = ['model-access', 'cloud-computer', 'team-billing', 'pay-create', 'account-migration', 'dashboard-handoff']

const root = fileURLToPath(new URL('../../../', import.meta.url))
const CALL = new RegExp(`functions/v1/(${OFFICIAL_FUNCTIONS.join('|')})\\b|functions\\.invoke\\(\\s*['"\`](${OFFICIAL_FUNCTIONS.join('|')})['"\`]`)

type Gate = { capability: string; gate: string; why: string } | { pending: string }

/** Each calling file, the capability that admits it, and the file holding that check (itself or its only entry). */
const GATES: Record<string, Gate> = {
  'apps/desktop/electron/model-access.ts': { capability: 'platform_models', gate: 'apps/desktop/electron/model-access.ts', why: 'every call goes through invokeModelAccessAs' },
  'apps/desktop/src/lib/agents/agentModelSelection.ts': { capability: 'platform_models', gate: 'apps/desktop/src/lib/agents/agentModelSelection.ts', why: 'every call goes through invokeModelAccess' },
  'apps/desktop/src/lib/voice/voice-access.ts': { capability: 'platform_models', gate: 'apps/desktop/src/components/chat/VoiceChatComposer.tsx', why: 'the microphone and the voice model list (voice-models.ts) are its only entries' },
  'apps/desktop/electron/team-model-funding.ts': { capability: 'billing', gate: 'apps/desktop/electron/team-model-funding.ts', why: 'readTeamModelContext checks first' },
  'apps/desktop/electron/mcp/gugu-team-tools.ts': { capability: 'team_org', gate: 'apps/desktop/electron/acp-engine-utils.ts', why: 'team tools are listed only there' },
  'apps/desktop/electron/team-payment-checkout.ts': { capability: 'billing', gate: 'apps/desktop/src/features/team/TeamPanel.tsx', why: 'top-up opens only from the credits section (teamSectionOpen)' },
  'apps/desktop/src/features/team/accountMigration.ts': { capability: 'team_org', gate: 'apps/desktop/src/components/settings/AccountSection.tsx', why: 'AccountIdentityMigration is its only entry' },
  'apps/desktop/src/lib/session/openDashboard.ts': { capability: 'billing', gate: 'apps/desktop/src/session/renderer/features/settings/subscriptions/SubscriptionsSettingsPage.tsx', why: 'membership rows; the other callers are members-only official model rows' },
  'packages/core/src/cloud/cloudComputer.ts': { capability: 'cloud_computer', gate: 'packages/core/src/cloud/cloudComputer.ts', why: 'cloudComputerBaseUrl returns null unless its caller passes enabled (checked below)' },
  'apps/mobile/runtime/phone-agent-cloud.mjs': { pending: 'Android phone agents run only on official models; the phone host must wait for capabilities before it starts' },
  'apps/mobile/runtime/phone-agent-network.mjs': { pending: 'same phone agent runtime as phone-agent-cloud.mjs' },
}

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === 'tests' || entry.name === '__tests__') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, out)
    else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) out.push(path)
  }
  return out
}

const code = (text: string) => text.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')

describe('official-only Edge Function calls', () => {
  const callers = ['apps', 'packages'].flatMap(dir => sources(join(root, dir)))
    .filter(path => CALL.test(code(readFileSync(path, 'utf8'))))
    .map(path => relative(root, path).split('\\').join('/'))
    .sort()

  it('every calling file names its capability gate', () => {
    expect(callers).toEqual(Object.keys(GATES).sort())
  })

  it('each named gate checks that capability', () => {
    for (const [file, gate] of Object.entries(GATES)) {
      if ('pending' in gate) continue
      const text = readFileSync(join(root, gate.gate), 'utf8')
      const checked = text.includes(`'${gate.capability}'`)
        || (gate.capability === 'cloud_computer' && /enabled\b/.test(text))
      expect(checked, `${file}: ${gate.gate} should check '${gate.capability}' (${gate.why})`).toBe(true)
    }
  })

  it('every cloud computer address is built from the installation capability', () => {
    const builders = callersOf('cloudComputerBaseUrl({')
    expect(builders.length).toBeGreaterThan(0)
    for (const [file, text] of builders) {
      const calls = text.split('cloudComputerBaseUrl({').slice(1).map(rest => rest.slice(0, 200))
      for (const call of calls) {
        expect(/enabled:\s*(cloudComputerEnabled\(\)|await capabilityOffered\('cloud_computer'\))/.test(call), `${file}: ${call.slice(0, 80)}`).toBe(true)
      }
    }
  })
})

function callersOf(marker: string): [string, string][] {
  return ['apps', 'packages'].flatMap(dir => sources(join(root, dir)))
    .map(path => [relative(root, path), readFileSync(path, 'utf8')] as [string, string])
    .filter(([file, text]) => text.includes(marker) && !file.endsWith('cloudComputer.ts'))
}
