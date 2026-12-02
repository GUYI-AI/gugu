import { describe, expect, it } from 'vitest'
import {
  loadCodexAppServerCapabilities,
  PRODUCT_CAPABILITY_PACKAGES,
  sessionBundleUserMcpFor,
  type SessionCapabilityBundle,
} from '../../../../apps/desktop/electron/capability-bundle'

const fixtureUrl = 'https://fixture.example/mcp'
const fixtureDirectory = '/tmp/gugu-bundle-fixture'
const context = { cwd: fixtureDirectory, lifecycle: 'fresh' as const }

function materialize(
  servers: SessionCapabilityBundle['mcpServers'],
  env: Record<string, string | undefined> = {},
) {
  return loadCodexAppServerCapabilities({
    mcpServers: servers,
    mcpDisabled: undefined,
    env: { GUGU_HOME: fixtureDirectory, ...env },
    model: null,
    autonomy: null,
    promptBlocks: { platform: 'Fixture platform.' },
    packages: PRODUCT_CAPABILITY_PACKAGES,
    extensionSkills: [],
    extensionApps: [],
    extensionServerOrigins: [],
  }, context)
}

const http = { name: 'gugu', transport: 'http', url: fixtureUrl, owner: 'gugu' } as const

describe('desktop MCP bundle materialization', () => {
  it.each([
    { value: 'Bearer fixture-literal', env: {}, expected: 'fixture-literal' },
    { value: '${FIXTURE_AUTH}', env: { FIXTURE_AUTH: 'Bearer fixture-reference' }, expected: 'fixture-reference' },
  ])('keeps HTTP authorization in the launch environment for $expected', ({ value, env, expected }) => {
    const result = materialize([{ ...http, headers: [{ name: 'aUtHoRiZaTiOn', value }] }], env)
    expect(result.spawnEnv).toMatchObject({ GUGU_SESSION_MCP_BEARER_GUGU: expected })
    expect(result.spawnEnv).not.toHaveProperty('FIXTURE_AUTH')
    expect(result.threadConfig).toMatchObject({
      'mcp_servers.gugu.url': fixtureUrl,
      'mcp_servers.gugu.bearer_token_env_var': 'GUGU_SESSION_MCP_BEARER_GUGU',
    })
    expect(JSON.stringify(result.threadConfig)).not.toContain(expected)
  })

  it('leaves an uncredentialed HTTP declaration without a bearer environment reference', () => {
    const result = materialize([{ ...http, headers: [] }])
    expect(result.threadConfig).toMatchObject({ 'mcp_servers.gugu.url': fixtureUrl })
    expect(Object.keys(result.threadConfig ?? {})).not.toContain('mcp_servers.gugu.bearer_token_env_var')
    expect(result.spawnEnv).not.toHaveProperty('GUGU_SESSION_MCP_BEARER_GUGU')
  })

  it('rejects unsupported HTTP headers in their original order', () => {
    expect(() => materialize([{
      ...http,
      headers: [
        { name: 'X-First', value: 'fixture-one' },
        { name: 'Authorization', value: 'Bearer fixture-literal' },
        { name: 'X-Second', value: 'fixture-two' },
      ],
    }])).toThrow("Session MCP 'gugu' has unsupported headers: X-First, X-Second")
  })

  it('keeps the first authorization value from case variants in user configuration', async () => {
    const result = await sessionBundleUserMcpFor('droid', async () => [{
      name: 'fixture', transport: 'http', url: fixtureUrl, providers: ['droid'],
      headers: { Authorization: 'Bearer first-fixture', authorization: 'Bearer second-fixture' },
    }])
    const ref = '${GUGU_SESSION_MCP_ENV_FIXTURE_AUTH}'
    expect(result.servers).toEqual([{
      name: 'fixture', transport: 'http', url: fixtureUrl, owner: 'user',
      headers: [{ name: 'Authorization', value: ref }, { name: 'authorization', value: ref }],
    }])
    expect(result.env).toEqual({ GUGU_SESSION_MCP_ENV_FIXTURE_AUTH: 'Bearer first-fixture' })
  })

  it('preserves stdio command arguments and working directory in the provider configuration', () => {
    const result = materialize([{
      name: 'fixture',
      transport: 'stdio',
      owner: 'user',
      library: true,
      command: 'fixture-program',
      args: ['fixture-arg'],
      cwd: fixtureDirectory,
    }])
    expect(result.threadConfig).toMatchObject({
      'mcp_servers.fixture.command': 'fixture-program',
      'mcp_servers.fixture.args': ['fixture-arg'],
      'mcp_servers.fixture.cwd': fixtureDirectory,
    })
  })
})
