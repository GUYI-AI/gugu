import { describe, expect, it } from 'vitest';
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';
import { CODEX_GUGU_CAPABILITY_PACKAGE, materializeCodexSessionBundle } from '@gugu/session-plugins/agents';

const cwd = '/fixture/workspace';
const endpoint = 'http://127.0.0.1:44100/mcp';
const prompt = { value: 'Stable platform\nStable identity', delivered: ['platform', 'identity'] };

function bundle(overrides: Partial<SessionCapabilityBundle> = {}): SessionCapabilityBundle {
  return {
    mcpServers: [{ name: 'gugu', transport: 'http', url: endpoint, authorizationEnv: 'FIXTURE_MCP_TOKEN' }],
    env: { CODEX_HOME: '/fixture/codex', FIXTURE_MCP_TOKEN: 'Bearer fixture-token' },
    model: null, autonomy: null,
    promptBlocks: { platform: 'Stable platform\n', identity: 'Stable identity', threadBootstrap: 'Recent turns' },
    packages: [CODEX_GUGU_CAPABILITY_PACKAGE],
    ...overrides,
  };
}

describe('Codex session bundle materialization', () => {
  it.each([
    { surface: 'app-server', lifecycle: 'fresh', expected: prompt },
    { surface: 'app-server', lifecycle: 'fork', expected: prompt },
    { surface: 'app-server', lifecycle: 'resume', expected: undefined },
    { surface: 'acp', lifecycle: 'resume', expected: prompt },
  ] as const)('delivers stable instructions for $surface $lifecycle', ({ surface, lifecycle, expected }) => {
    expect(materializeCodexSessionBundle({ surface, lifecycle, cwd }, bundle()).prompt).toEqual(expected);
  });

  it('keeps the built-in server enabled while forwarding the personal server toggle', () => {
    const input = bundle({ mcpDisabled: ['gugu', 'personal-tools'] });
    const appServer = materializeCodexSessionBundle({ surface: 'app-server', lifecycle: 'fresh', cwd }, input);
    const acp = materializeCodexSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd }, input);

    expect(appServer.threadConfig).toMatchObject({
      'mcp_servers.gugu.url': endpoint,
      'mcp_servers.gugu.bearer_token_env_var': 'GUGU_SESSION_MCP_BEARER_GUGU',
      'mcp_servers.personal_tools.enabled': false,
    });
    expect(appServer.threadConfig).not.toHaveProperty(['mcp_servers.gugu.enabled']);
    expect(JSON.parse(acp.env.GUGU_CODEX_MCP_CONFIG ?? 'null')).toEqual({
      gugu: { url: endpoint, bearer_token_env_var: 'GUGU_SESSION_MCP_BEARER_GUGU' },
      personal_tools: { enabled: false },
    });
    expect(acp.acp?.mcpServers).toEqual([{ type: 'http', name: 'gugu', url: endpoint, headers: [] }]);
    for (const materialized of [appServer, acp]) {
      expect(materialized.env.FIXTURE_MCP_TOKEN).toBeUndefined();
      expect(materialized.env.GUGU_SESSION_MCP_BEARER_GUGU).toBe('fixture-token');
    }
  });
});
