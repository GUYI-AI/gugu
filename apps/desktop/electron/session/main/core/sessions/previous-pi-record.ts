import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { readJsonlLines } from '@gugu/core/local/jsonl.mjs';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { PI_AGENT_DIR_LEAF, piAgentDir } from '@gugu/session-plugins/agents/pi-agent-dir';
import type { SessionRow } from './orchestration/types';
import { homePath } from '@gugu/core/local/state/localData';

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
  const runtime = homePath(home, 'runtime-sessions', `pi-${PI_AGENT_DIR_LEAF.tui}`);
  if (parent !== root && (basename(parent) !== 'sessions' || dirname(dirname(parent)) !== runtime)) return null;
  const file = join(root, basename(folder), basename(path));
  return validatePiRecord(file, root, row.id, path === id || reported?.providerSessionId === path ? undefined : reported?.providerSessionId);
}

async function validatePiRecord(file: string, root: string, sessionId: string, expected?: string): Promise<string | null> {
  try {
    if (!(await stat(file)).isFile()) return null;
    if (await realpath(file) !== join(await realpath(root), basename(dirname(file)), basename(file))) return null;
    let header = true;
    for await (const line of readJsonlLines(createReadStream(file))) {
      if (!header && !line) continue;
      const entry = JSON.parse(line);
      if (header) {
        if (!matchesHeader(entry, file, sessionId, expected)) return null;
        header = false;
        continue;
      }
      if (entry.type === 'message' && entry.message?.role === 'user' && typeof entry.id === 'string' && entry.id && entry.message.content) return file;
    }
  } catch { return null; } // Missing, unreadable or undecodable is not evidence of resumability.
  return null;
}

function matchesHeader(entry: { type?: string; id?: unknown }, file: string, sessionId: string, expected?: string) {
  return entry.type === 'session' && typeof entry.id === 'string' && entry.id !== '' && entry.id !== sessionId
    && basename(file).endsWith(`_${entry.id}.jsonl`) && (expected === undefined || entry.id === expected);
}
