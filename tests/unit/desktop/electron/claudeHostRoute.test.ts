/** Where a Claude launch whose address Gugu supplies gets its route from: not from the folder's settings files. */
import { describe, expect, it } from 'vitest'
import { CLAUDE_HOST_ROUTE_ENV, pluginRegistry } from '@gugu/session-plugins/agents'
import type { SessionModelCapability } from '@gugu/session-core/agents/plugins'
import { claudeApiKeyEnv } from '../../../../apps/desktop/electron/session/main/core/agents/harness-connection-launch'

const load = (capability: Partial<SessionModelCapability>) =>
  pluginRegistry.get('claude')!.behavior.sessionBundle!.platformModel!.load({
    dialect: 'provider-env', model: 'claude-sonnet-5', ...capability,
  } as SessionModelCapability)

const platform = {
  platformProvider: { baseUrl: 'https://relay.test/v1', apiKey: 'token' },
  platformSettingsEnv: { ANTHROPIC_BASE_URL: 'https://relay.test', ANTHROPIC_AUTH_TOKEN: 'token', ANTHROPIC_API_KEY: '' },
}

describe('Claude launches with a route from Gugu', () => {
  it('hands a platform launch the host switches in its process environment', () => {
    expect(load(platform).spawnEnv).toMatchObject(CLAUDE_HOST_ROUTE_ENV)
  })

  it('hands a custom connection the same switches', () => {
    expect(claudeApiKeyEnv('key', 'https://gateway.test')).toMatchObject(CLAUDE_HOST_ROUTE_ENV)
  })

  it('leaves which hosts skip the proxy out of the folder\'s hands', () => {
    expect(CLAUDE_HOST_ROUTE_ENV.CLAUDE_CODE_HOST_KEPT_ENV.split(',')).toContain('NO_PROXY')
  })

  it('pins every provider switch off for a platform launch', () => {
    const env = (load(platform).settingsOverride as { env: Record<string, string> }).env
    for (const provider of ['BEDROCK', 'VERTEX', 'FOUNDRY', 'MANTLE', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD', 'GATEWAY']) {
      expect(env[`CLAUDE_CODE_USE_${provider}`]).toBe('')
    }
  })

  it('leaves a session on the person\'s own account as it was', () => {
    expect(load({}).spawnEnv).toEqual({ ANTHROPIC_MODEL: 'claude-sonnet-5' })
  })
})
