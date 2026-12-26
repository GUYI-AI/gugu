// Every terminal of the app's tmux server gets the environment it was started with, and nothing an earlier one had: a
// terminal on the person's own subscription must not run on the model another terminal picked. Its command arrives whole
// however long it is. Real tmux.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { quoteShellArg } from '../../../../foundation/shell-escape';
import { clearTerminalStarts, writeTerminalStart } from './terminal-start-file';
import { buildTmuxShellLine } from './tmux-session-name';

const bundled = join(process.cwd(), 'tmux-bundle/tmux');
const binary = existsSync(bundled) ? bundled : 'tmux';
const available = process.platform !== 'win32' && spawnSync(binary, ['-V']).status === 0;
let dir = '', label = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tmux-env-'));
  label = dir.split('/').pop()!;
  vi.stubEnv('GUGU_HOME', join(dir, 'home'));
});
afterEach(() => {
  spawnSync(binary, ['-L', label, 'kill-server'], { env: { PATH: process.env.PATH, TMUX_TMPDIR: dir } });
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const starts = () => existsSync(join(dir, 'home/terminal-starts')) ? readdirSync(join(dir, 'home/terminal-starts')) : [];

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

it.runIf(available)('gives terminals opened at the same moment their own values', async () => {
  await terminal('first', {});
  const names = Array.from({ length: 24 }, (_, index) => `t${index}`);
  await Promise.all(names.map((name) => new Promise((done) => {
    const line = buildTmuxShellLine(`gugu-${name}`, `echo "$OWN_${name}" > ${join(dir, name)}.part; mv ${join(dir, name)}.part ${join(dir, name)}; sleep 60`, { binary, socketLabel: label });
    spawn('/bin/sh', ['-c', line], { env: { ...base, TMUX_TMPDIR: dir, [`OWN_${name}`]: name }, stdio: 'ignore' }).on('exit', done);
  })));
  await expect.poll(() => names.filter((name) => existsSync(join(dir, name))).length).toBe(names.length);
  expect(names.map((name) => readFileSync(join(dir, name), 'utf8').trim())).toEqual(names);
  expect(starts()).toEqual([]);
});

it.runIf(available)('opens on a first message of any length, unchanged, and keeps no copy of it', async () => {
  for (const [name, message] of [
    ['chinese', '请把这件事做完。'.repeat(690)],
    ['quoted', `it's "$(touch ${dir}/ran)" \`touch ${dir}/ran\` \\ $HOME\n`.repeat(150)],
  ] as const) {
    const out = join(dir, name);
    const command = `printf '%s' ${quoteShellArg(message)} > ${out}.part; mv ${out}.part ${out}; sleep 60`;
    spawnSync('/bin/sh', ['-c', buildTmuxShellLine(`gugu-${name}`, command, { binary, socketLabel: label })], { env: { ...base, TMUX_TMPDIR: dir } });
    await expect.poll(() => existsSync(out)).toBe(true);
    expect(readFileSync(out, 'utf8')).toBe(message);
  }
  expect(existsSync(join(dir, 'ran'))).toBe(false);
  expect(starts()).toEqual([]);
});

it('keeps no copy of the command when the terminal does not open', () => {
  const refusing = join(dir, 'refusing-tmux');
  writeFileSync(refusing, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  for (const program of [refusing, join(dir, 'missing-tmux')]) {
    const line = buildTmuxShellLine('gugu-none', 'the first message', { binary: program, socketLabel: label });
    expect(starts()).toHaveLength(1);
    expect(spawnSync('/bin/sh', ['-c', line], { env: base }).status).not.toBe(0);
    expect(starts()).toEqual([]);
  }
});

it('writes no command to attach to a running terminal, and clears at boot what was left', () => {
  buildTmuxShellLine('gugu-running', 'the first message', { binary, socketLabel: label, attachOnly: true });
  expect(starts()).toEqual([]);
  writeTerminalStart('left by a terminal that never opened');
  expect(starts()).toHaveLength(1);
  clearTerminalStarts();
  expect(starts()).toEqual([]);
});
