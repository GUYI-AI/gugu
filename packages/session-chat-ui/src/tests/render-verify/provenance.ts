/**
 * Which code a render-verify report judged: every report opens with this line (the code's sha, origin/dev's head and how
 * many commits behind it the code is), so a finding is never read against code that is not the latest. origin/dev is
 * fetched first; when the fetch fails the line says the count is against the local ref.
 */
// vitest.config.ts loads this module before its aliases are available.
import { execFileSync } from '../../../../core/src/local/childProcess.ts';

export type Provenance = { sha: string; dev: string; behind: number; fetched: boolean; line: string };

export function provenance(cwd = process.cwd()): Provenance {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 }).trim();
  let fetched = true;
  try { git('fetch', '-q', 'origin', 'dev'); } catch { fetched = false; }
  const sha = git('rev-parse', 'HEAD');
  const dev = git('rev-parse', 'origin/dev');
  const behind = Number(git('rev-list', '--count', 'HEAD..origin/dev'));
  const line = `[render-verify] code ${sha.slice(0, 11)} · origin/dev ${dev.slice(0, 11)} · ${behind} commits behind${fetched ? '' : ' (fetch failed: against the local origin/dev)'}`;
  return { sha, dev, behind, fetched, line };
}
