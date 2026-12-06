import { statSync } from 'node:fs';
import { join } from 'node:path';
import { MissingProviderSessionError } from '@gugu/session-core/acp';
import type { AcpSpawnContext, IAcpBehavior } from '@gugu/session-core/agents/plugins';
import { openAntigravityStateView } from './mcp-state-view';

function hasConversationDatabase(path: string): boolean {
  try {
    if (!statSync(path).isFile()) throw new Error('Antigravity conversation path is not a database file');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether this stored conversation lives in the legacy store under `root` (the managed `.gemini`): the standalone
 * `agy_acp_server` opens those, `agy` every other one. A conversation that is in neither store is not legacy.
 */
export function isLegacyAntigravityConversation(root: string, id: string): boolean {
  return CONVERSATION_ID.test(id) && hasConversationDatabase(join(root, 'antigravity-acp', 'conversations', `${id}.db`));
}

function antigravityStore(env: Readonly<Record<string, string>>, id: string): 'antigravity-acp' | 'antigravity-cli' {
  if (!CONVERSATION_ID.test(id)) {
    throw new Error('Antigravity stored conversation has an invalid id');
  }
  const root = env.GEMINI_HOME?.trim();
  if (!root) throw new Error('Antigravity stored conversation requires the managed GEMINI_HOME');
  if (!statSync(root).isDirectory()) throw new Error('Antigravity managed GEMINI_HOME is not a directory');
  const legacy = hasConversationDatabase(join(root, 'antigravity-acp', 'conversations', `${id}.db`));
  const cli = hasConversationDatabase(join(root, 'antigravity-cli', 'conversations', `${id}.db`));
  if (legacy && cli) throw new Error('Antigravity conversation exists in both stores; refuse an ambiguous resume');
  if (!legacy && !cli) throw new MissingProviderSessionError('Antigravity stored conversation was not found in either store');
  return legacy ? 'antigravity-acp' : 'antigravity-cli';
}

export const antigravitySessionProgram: NonNullable<IAcpBehavior['sessionProgram']> = ctx =>
  antigravityStore(ctx.env, ctx.providerSessionId) === 'antigravity-acp' ? 'antigravity' : undefined;

export function buildAntigravityAcpSpawn(ctx: AcpSpawnContext) {
  const legacy = ctx.authProgram === null || ctx.sessionProgram === 'antigravity';
  if (legacy) {
    const command = ctx.programs?.antigravity ?? (ctx.authProgram === null ? ctx.cli : undefined);
    if (!command) throw new Error('Antigravity legacy store requires the host-resolved agy_acp_server installation');
    return { command, args: [], env: ctx.env };
  }
  const root = ctx.env.GEMINI_HOME?.trim();
  if (!root) throw new Error('Antigravity CLI ACP requires the managed GEMINI_HOME');
  // A sign-in writes the shared dir itself; every other process gets its own MCP state (./mcp-state-view.ts).
  if (ctx.authProgram !== undefined) return { command: ctx.cli, args: ['acp', '--stdio', '--gemini-dir', root], env: ctx.env };
  const view = openAntigravityStateView(root);
  return { command: ctx.cli, args: ['acp', '--stdio', '--gemini-dir', view.dir], env: ctx.env, release: view.release };
}
