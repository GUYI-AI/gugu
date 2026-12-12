import { open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { PI_AGENT_DIR_LEAF, piAgentDir } from '@gugu/session-plugins/agents/pi-agent-dir';
import type { SessionRow } from './orchestration/types';

// Pi's TUI reports the exact session file. Its old per-run config view can be gone, but
// sessionConfigRootView linked sessions/ into the shared store. Never pick by cwd or mtime.
export async function previousPiRecord(row: SessionRow): Promise<string | null> {
  const id = row.providerSessionId;
  const reported = row.config?.nativeRecord;
  const path = id && id !== row.id ? id : reported?.path;
  if (!path || !isAbsolute(path)) return null;
  const home = resolveGuguHome();
  const root = join(piAgentDir('tui', home), 'sessions');
  const folder = dirname(path);
  const parent = dirname(folder);
  const runtime = join(home, 'runtime-sessions', `pi-${PI_AGENT_DIR_LEAF.tui}`);
  if (parent !== root && (basename(parent) !== 'sessions' || dirname(dirname(parent)) !== runtime)) return null;
  const file = join(root, basename(folder), basename(path));
  return validatePiRecord(file, root, row.id, path === id || reported?.providerSessionId === path ? undefined : reported?.providerSessionId);
}

async function validatePiRecord(file: string, root: string, sessionId: string, expected?: string): Promise<string | null> {
  try {
    if (!(await stat(file)).isFile()) return null;
    if (await realpath(file) !== join(await realpath(root), basename(dirname(file)), basename(file))) return null;
    const handle = await open(file, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(64 * 1024));
      const [header, ...lines] = buffer.toString('utf8', 0, bytesRead).split('\n');
      const record = JSON.parse(header);
      if (record.type !== 'session' || !record.id || typeof record.id !== 'string' || record.id === sessionId
        || !basename(file).endsWith(`_${record.id}.jsonl`)) return null;
      if (expected !== undefined && record.id !== expected) return null;
      for (const line of lines) {
        if (!line) continue;
        const entry = JSON.parse(line);
        if (entry.type === 'message' && entry.message?.role === 'user' && typeof entry.id === 'string' && entry.id && entry.message.content) return file;
      }
    } finally { await handle.close(); }
  } catch { return null; } // Missing, unreadable or undecodable is not evidence of resumability.
  return null;
}
