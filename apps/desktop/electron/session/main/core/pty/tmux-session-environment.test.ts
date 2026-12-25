// Every terminal of the app's tmux server gets the environment it was started with, and nothing an earlier one had: a
// terminal on the person's own subscription must not run on the model another terminal picked. Real tmux.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildTmuxShellLine } from './tmux-session-name';

const bundled = join(process.cwd(), 'tmux-bundle/tmux');
const binary = existsSync(bundled) ? bundled : 'tmux';
const available = process.platform !== 'win32' && spawnSync(binary, ['-V']).status === 0;
let dir = '', label = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tmux-env-'));
  label = dir.split('/').pop()!;
});
afterEach(() => {
  spawnSync(binary, ['-L', label, 'kill-server'], { env: { PATH: process.env.PATH, TMUX_TMPDIR: dir } });
  rmSync(dir, { recursive: true, force: true });
});

const base = { PATH: process.env.PATH!, HOME: '/', LANG: 'C.UTF-8', TERM: 'xterm' };
/** Opens a terminal the way the app does and reads the environment its program got. Without a tty only the attach fails. */
async function terminal(name: string, env: Record<string, string>, before = ''): Promise<Map<string, string>> {
  const out = join(dir, name);
  const line = buildTmuxShellLine(`gugu-${name}`, `env > ${out}.part; mv ${out}.part ${out}; sleep 60`, { binary, socketLabel: label });
  spawnSync('/bin/sh', ['-c', `${before}${line}`], { env: { ...base, TMUX_TMPDIR: dir, ...env } });
  await expect.poll(() => existsSync(out)).toBe(true);
  return new Map(readFileSync(out, 'utf8').split('\n').filter(Boolean).map((row) => [row.slice(0, row.indexOf('=')), row.slice(row.indexOf('=') + 1)]));
}
const platform = { ANTHROPIC_BASE_URL: 'http://platform', ANTHROPIC_API_KEY: 'made-up', CODEX_PLATFORM: 'yes' };

it.runIf(available)('drops what an earlier terminal had and this one was not given', async () => {
  expect((await terminal('platform', platform)).get('ANTHROPIC_BASE_URL')).toBe('http://platform');
  const own = await terminal('own', { OWN: 'mine' });
  expect(Object.keys(platform).filter((name) => own.has(name))).toEqual([]);
  expect(own.get('OWN')).toBe('mine');
  for (const name of ['PATH', 'HOME', 'LANG'] as const) expect(own.get(name)).toBe(base[name]);
});

it.runIf(available)('gives a terminal its own values after one without them', async () => {
  await terminal('own', { OWN: 'mine' });
  const given = await terminal('platform', { ...platform, ANTHROPIC_BASE_URL: 'http://second' });
  expect(given.get('ANTHROPIC_BASE_URL')).toBe('http://second');
  expect(given.get('ANTHROPIC_API_KEY')).toBe('made-up');
  expect(given.has('OWN')).toBe(false);
});

it.runIf(available)('reads the names whatever bytes the values hold', async () => {
  await terminal('first', { OWN: 'first' });
  const second = await terminal('second', { OWN: 'second' }, "BYTES=$(printf 'a\\377b'); export BYTES; ");
  expect(second.has('BYTES')).toBe(true);
  expect(second.get('OWN')).toBe('second');
});
