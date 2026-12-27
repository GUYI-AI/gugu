import type { AcpSpawnContext } from '@gugu/session-core/agents/plugins';
import { basename, join } from 'node:path';
import { openAntigravityStateView } from './mcp-state-view';

/**
 * Every ACP process runs `agy acp` on its own view of the managed `.gemini` (MCP state, ./mcp-state-view.ts), with the
 * session's launch arguments (full access, ./session-bundle.ts `launchArgs`). It logs to a file named after the view,
 * in agy's own log directory, so the host knows where to read this process's failures (./executor-log.ts).
 */
export function buildAntigravityAcpSpawn(ctx: AcpSpawnContext) {
  const root = ctx.env.GEMINI_HOME?.trim();
  if (!root) throw new Error('Antigravity ACP requires the managed GEMINI_HOME');
  const view = openAntigravityStateView(root);
  const harnessLog = join(view.dir, 'antigravity-cli', 'log', `acp-server-gugu-${basename(view.dir)}.log`);
  return {
    command: ctx.cli,
    args: ['acp', '--stdio', '--gemini-dir', view.dir, '--log-file', harnessLog, ...(ctx.capabilityArgs ?? [])],
    env: ctx.env,
    harnessLog,
    release: view.release,
  };
}
