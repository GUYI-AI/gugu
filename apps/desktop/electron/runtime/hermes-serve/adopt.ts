// A Hermes session Gugu started before Hermes moved to Gugu's own HERMES_HOME lives in the person's state.db, and
// Gugu's `hermes serve` cannot resume it. On its first resume it is moved over with Hermes' own public entry points:
// `hermes sessions export --session-id` against the person's home (a read-only open of their store), then the
// dashboard's `POST /api/sessions/import` on Gugu's own serve (the same server and token the bridge already uses).
// Only that one session id is moved, the person's store is never written, and the move is recorded beside Gugu's
// HERMES_HOME so it happens once. A failure is reported as such, never turned into a fresh session.
// Measured on Hermes v2026.9.24 (juma3, 2026-12-05): see rig/hermes-move-probe.mts in the managed-home lane.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '../../../../../packages/core/src/local/childProcess.ts';
import { loopbackFetch } from '../../../../../packages/core/src/local/loopback.ts';

const run = promisify(execFile);

/** The record of moved session ids, inside Gugu's HERMES_HOME. */
export const ADOPTED_FILE = '.gugu-adopted-sessions.json';
/** Written by the configuration import beside the managed root (`AGENT_HOME_MARKER`); names the person's root. */
const IMPORT_MARKER = '.gugu-agent-home.json';

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function adoptedIds(home: string): string[] {
  const value = readJson(join(home, ADOPTED_FILE));
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

/** The person's Hermes home, as the configuration import recorded it; null when Gugu never imported from one. */
export function personHermesHome(guguHome: string): string | null {
  const marker = readJson(join(dirname(guguHome), IMPORT_MARKER)) as { sourceRoot?: unknown } | null;
  return typeof marker?.sourceRoot === 'string' && marker.sourceRoot ? marker.sourceRoot : null;
}

/**
 * Move `sessionId` from the person's store into Gugu's. Returns false when there is nothing to move (already moved, or
 * no person's home on record): the caller reports the resume refusal it had. Throws when the move itself fails.
 */
export async function adoptEarlierSession(opts: {
  sessionId: string;
  guguHome: string;
  bin: string;
  serve: { port: number; token: string };
}): Promise<boolean> {
  const { sessionId, guguHome, bin, serve } = opts;
  const adopted = adoptedIds(guguHome);
  if (adopted.includes(sessionId)) return false;
  const person = personHermesHome(guguHome);
  if (!person) return false;
  const scratch = mkdtempSync(join(tmpdir(), 'gugu-hermes-move-'));
  try {
    const file = join(scratch, 'session.jsonl');
    try {
      await run(bin, ['sessions', 'export', file, '--session-id', sessionId], {
        env: { ...process.env, HERMES_HOME: person }, timeout: 60_000, maxBuffer: 1 << 20,
      });
    } catch (error) {
      const said = String((error as { stdout?: string; stderr?: string }).stderr || (error as { stdout?: string }).stdout || '').trim();
      throw new Error(`Could not read this conversation from your own Hermes to continue it in Gugu (${said.split('\n').pop() || 'export failed'})`);
    }
    const sessions = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as unknown);
    const response = await loopbackFetch(`http://127.0.0.1:${serve.port}/api/sessions/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Hermes-Session-Token': serve.token },
      body: JSON.stringify({ sessions }),
    });
    if (!response.ok) {
      throw new Error(`Could not move this conversation into Gugu's Hermes (HTTP ${response.status}: ${(await response.text()).slice(0, 200)})`);
    }
    writeFileSync(join(guguHome, ADOPTED_FILE), `${JSON.stringify([...adopted, sessionId])}\n`, { mode: 0o600 });
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
