// The Beta server's command is `gugu-server-beta`. Text that tells a person to run `gugu-server` there names a command
// the machine does not have.
import { afterEach, describe, expect, it, vi } from 'vitest'
import enSettings from '../../../../apps/desktop/src/i18n/locales/en-US/settings'
import zhSettings from '../../../../apps/desktop/src/i18n/locales/zh-CN/settings'

function sentences(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') return sentences((value as (...args: unknown[]) => unknown)({ pid: 1, version: '1', limit: 'tunnel', used: 3, max: 3 }, 'x', 'y'))
  return Object.values(value as object).flatMap(sentences)
}

async function load(channel: 'stable' | 'beta') {
  vi.resetModules()
  vi.stubGlobal('__GUGU_SERVER_CHANNEL__', channel)
  const [{ cliText }, { serverNames }, limit, tunnel, { AgentHomeNotImported }] = await Promise.all([
    import('../../../../apps/desktop/electron/server/cli-text'),
    import('../../../../apps/desktop/electron/server/server-names'),
    import('../../../../packages/core/src/cloud/machineLimit'),
    import('../../../../packages/core/src/cloud/remoteTunnel'),
    import('../../../../packages/session-core/src/agents/plugins/helpers/agent-home-import'),
  ])
  const texts = [cliText({ LANG: 'en_US' }), cliText({ LANG: 'zh_CN' }), limit.MACHINE_LIMIT_NEXT_STEP, tunnel.SERVER_LOGIN_ACTION, new AgentHomeNotImported('codex').message]
  return { bin: serverNames(channel).bin, texts: texts.flatMap(sentences), usage: [cliText({ LANG: 'en_US' }).usage, cliText({ LANG: 'zh_CN' }).usage] }
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('the server command in text for people', () => {
  it.each(['stable', 'beta'] as const)('is the installed one (%s)', async (channel) => {
    const { bin, texts } = await load(channel)
    const named = texts.flatMap((text) => text.match(/gugu-server(?! revoke-login)\S*/g) ?? []).map((name) => name.replace(/[^\w-].*$/, ''))
    expect(named.length).toBeGreaterThan(80)
    expect([...new Set(named)]).toEqual([bin])
  })

  it('keeps the help line a released desktop looks for before it removes a machine', async () => {
    for (const usage of (await load('beta')).usage) expect(usage).toMatch(/gugu-server revoke-login.*--confirmed-session/)
  })

  it('is not written out in the app', () => {
    for (const settings of [enSettings, zhSettings]) expect(sentences(settings).filter((text) => /gugu-server/.test(text))).toEqual([])
  })
})
