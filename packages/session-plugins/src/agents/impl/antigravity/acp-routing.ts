import type { AcpSpawnContext } from '@gugu/session-core/agents/plugins';
import { openAntigravityStateView } from './mcp-state-view';

/** Every ACP process runs `agy acp` on its own view of the managed `.gemini` (MCP state, ./mcp-state-view.ts). */
export function buildAntigravityAcpSpawn(ctx: AcpSpawnContext) {
  const root = ctx.env.GEMINI_HOME?.trim();
  if (!root) throw new Error('Antigravity ACP requires the managed GEMINI_HOME');
  const view = openAntigravityStateView(root);
  return { command: ctx.cli, args: ['acp', '--stdio', '--gemini-dir', view.dir], env: ctx.env, release: view.release };
}
