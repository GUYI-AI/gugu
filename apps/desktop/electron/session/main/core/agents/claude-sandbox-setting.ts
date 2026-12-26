import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { app } from 'electron';
import { runWorkerRequest } from '../../../../foundation/worker-request';
import { desktopWorkerPath } from '../../worker-manifest';

const READ_TIMEOUT_MS = 5_000;

/**
 * Is Claude Code's sandbox on for a session in `cwd`, read as the CLI reads it with the session's HOME and
 * CLAUDE_CONFIG_DIR. Read each time it is asked (the person may turn it on at any time); a read that fails throws.
 */
export async function claudeSandboxEnabled(env: NodeJS.ProcessEnv, cwd: string): Promise<boolean> {
  const worker = desktopWorkerPath('claude-sandbox-setting');
  if (!existsSync(worker)) throw new Error(`the reading process is not built: ${worker}`);
  const sdkEntry = createRequire(join(app.getAppPath(), 'package.json')).resolve('@anthropic-ai/claude-agent-sdk');
  const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: env.HOME ?? process.env.HOME };
  if (env.CLAUDE_CONFIG_DIR?.trim()) childEnv.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  else delete childEnv.CLAUDE_CONFIG_DIR;
  let stderr = '';
  const reply = await runWorkerRequest(worker, { sdkEntry, cwd }, {
    env: childEnv, timeoutMs: READ_TIMEOUT_MS, serialization: 'json',
    stderr: chunk => { stderr = (stderr + chunk).slice(-500); },
    closed: code => new Error(`exited with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`),
    decode(value) {
      if (!value || typeof value !== 'object' || typeof (value as { enabled?: unknown }).enabled !== 'boolean') throw new Error('Invalid Claude sandbox setting response');
      return value as { enabled: boolean };
    },
  });
  return reply.enabled;
}
