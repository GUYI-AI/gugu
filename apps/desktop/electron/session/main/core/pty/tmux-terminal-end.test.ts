// An agent's terminal in tmux ends for whoever watches it the way its program ended: same code or signal, last lines still there.
// Real tmux, real terminals; each ending is compared with the same program without tmux.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as nodePty from 'node-pty';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearTerminalStarts } from './terminal-start-file';
import { buildTmuxShellLine } from './tmux-session-name';

const bundled = join(process.cwd(), 'tmux-bundle/tmux');
const binary = process.env.GUGU_TMUX_BIN || (existsSync(bundled) ? bundled : 'tmux');
const available = process.platform !== 'win32' && spawnSync(binary, ['-V']).status === 0;
let dir = '', label = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tmux-end-'));
  label = dir.split('/').pop()!;
  vi.stubEnv('GUGU_HOME', join(dir, 'home'));
});
afterEach(() => {
  tmux('kill-server');
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const env = () => ({ PATH: process.env.PATH!, HOME: dir, LANG: 'C.UTF-8', TERM: 'xterm-256color', SHELL: '/bin/sh', TMUX_TMPDIR: dir });
const tmux = (...args: string[]) => spawnSync(binary, ['-L', label, ...args], { env: env(), encoding: 'utf8' }).stdout.trim();
const listed = () => tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean);
const inTmux = (name: string, command: string, attachOnly = false, options: { binary?: string; showEnd?: boolean } = {}) =>
  buildTmuxShellLine(`gugu-${name}`, command, { binary, socketLabel: label, attachOnly, showEnd: true, ...options });
function watch(line: string) {
  let output = '';
  const pty = nodePty.spawn('/bin/sh', ['-c', line], { name: 'xterm-256color', cols: 100, rows: 30, cwd: dir, env: env() });
  pty.onData((data) => { output += data; });
  const end = new Promise<{ exitCode: number; signal?: number; after: string }>((resolve) => pty.onExit((info) =>
    // What stays on screen: all that came after tmux gave the screen back.
    setTimeout(() => resolve({ ...info, after: output.split('\x1b[?1049l').pop()!.replaceAll('\r\n', '\n') }), 50)));
  return { pty, end, shows: (text: string) => expect.poll(() => output, { timeout: 5_000 }).toContain(text) };
}

const said = `it's "done" \`touch ran\` $(touch ran) \\ 好`;
const say = `printf '%s\\n' 'it'\\''s "done" \`touch ran\` $(touch ran) \\ 好'`;
it.runIf(available).each([
  ['with a code', 'sleep 0.3; exit 7'],
  ['killed', 'sleep 0.3; kill -9 $$'],
  ['at once', 'exit 7'],
  ['normally', 'sleep 0.3; exit 0'],
])('%s, as without tmux', async (_, ending) => {
  const bare = await watch(`${say}; ${ending}`).end;
  const seen = await watch(inTmux('a', `cd ${dir}; ${say}; ${ending}`)).end;
  expect(bare.after).toContain(said);
  expect(seen).toMatchObject({ exitCode: bare.exitCode, signal: bare.signal, after: expect.stringContaining(said) });
  expect(seen.after).not.toContain('Killed');
  expect(existsSync(join(dir, 'ran'))).toBe(false);
  expect(listed()).toEqual([]);
});

it.runIf(available)("except a person's own shell: left after a failed command or Ctrl+C, it closes and says nothing", async () => {
  for (const [before, keys] of [['false\r', 'exit\r'], ['false\r', '\x04'], ['sleep 9\r', '\x03exit\r']]) {
    const shell = watch(inTmux('shell', 'echo open; exec /bin/sh -i', false, { showEnd: false }));
    await shell.shows('open');
    shell.pty.write('echo rea""dy\r');
    await shell.shows('ready');
    shell.pty.write(before);
    await new Promise((resolve) => setTimeout(resolve, 200));
    shell.pty.write(keys);
    const seen = await shell.end;
    expect(seen).toMatchObject({ exitCode: 0, after: expect.not.stringContaining('ready') });
    expect(listed()).toEqual([]);
  }
});

it.runIf(available)('and closes at once when an update removed its tmux while it ran', async () => {
  const removed = join(dir, 'old-tmux');
  symlinkSync(spawnSync('/bin/sh', ['-c', `command -v ${binary}`], { encoding: 'utf8' }).stdout.trim(), removed);
  const viewer = watch(inTmux('a', `echo started; while [ ! -e ${dir}/go ]; do sleep 0.05; done; exit 7`, false, { binary: removed }));
  await viewer.shows('started');
  rmSync(removed);
  const asked = Date.now();
  writeFileSync(join(dir, 'go'), '');
  await viewer.end;
  expect(Date.now() - asked).toBeLessThan(3_000);
  expect(listed()).toEqual([]);
});

it.runIf(available)('for everyone watching, each with its last lines', async () => {
  const viewers = [watch(inTmux('a', `echo started; while [ ! -e ${dir}/go ]; do sleep 0.05; done; ${say}; exit 7`))];
  await viewers[0].shows('started');
  viewers.push(watch(inTmux('a', '', true)), watch(inTmux('a', '', true)));
  for (const viewer of viewers) await viewer.shows('started');
  writeFileSync(join(dir, 'go'), '');
  for (const viewer of viewers) expect(await viewer.end).toMatchObject({ exitCode: 7, after: expect.stringContaining(said) });
});

it.runIf(available)('with nobody watching it leaves nothing, and the next one of its name starts afresh', async () => {
  const first = watch(inTmux('a', `echo started; while [ ! -e ${dir}/go ]; do sleep 0.05; done; exit 7`));
  await first.shows('started');
  first.pty.kill('SIGKILL');
  await first.end;
  expect(listed()).toEqual(['gugu-a']);
  writeFileSync(join(dir, 'go'), '');
  await expect.poll(listed).toEqual([]);
  expect((await watch(inTmux('a', 'exit 5')).end).exitCode).toBe(5);
});

it.runIf(available)('for whoever comes back to it after the app was gone', async () => {
  const first = watch(inTmux('a', `echo started; while [ ! -e ${dir}/go ]; do sleep 0.05; done; ${say}; exit 7`));
  await first.shows('started');
  first.pty.kill('SIGKILL');
  await first.end;
  clearTerminalStarts(); // the app starts again
  const second = watch(inTmux('a', '', true));
  await second.shows('started');
  writeFileSync(join(dir, 'go'), '');
  expect(await second.end).toMatchObject({ exitCode: 7, after: expect.stringContaining(said) });
});

it.runIf(available)('and closes when its start script is killed before it could tell', async () => {
  const viewer = watch(inTmux('a', 'echo started; sleep 60'));
  await viewer.shows('started');
  process.kill(Number(tmux('list-panes', '-t', 'gugu-a', '-F', '#{pane_pid}')), 'SIGKILL');
  await viewer.end;
  expect(listed()).toEqual([]);
});

it.runIf(available)('with its last lines readable by this account alone, and only until they are shown', async () => {
  const starts = join(dir, 'home/terminal-starts');
  await watch(inTmux('a', `${say}; exit 7`)).end;
  const [file] = readdirSync(starts);
  expect(readFileSync(join(starts, file), 'utf8')).toContain(said);
  expect([statSync(starts).mode & 0o777, statSync(join(starts, file)).mode & 0o777]).toEqual([0o700, 0o600]);
  await expect.poll(() => readdirSync(starts), { timeout: 8_000 }).toEqual([]);
});

it.runIf(available)("whatever the person's own tmux settings say, and leaves those alone", async () => {
  writeFileSync(join(dir, '.tmux.conf'), `set-option -g remain-on-exit on\nset-hook -g pane-died 'run-shell "touch ${dir}/theirs"'\n`);
  tmux('new-session', '-d', '-s', 'theirs', 'sleep 1');
  expect((await watch(inTmux('a', 'echo hi; sleep 0.3; exit 7')).end).exitCode).toBe(7);
  expect(existsSync(join(dir, 'theirs'))).toBe(false);
  await expect.poll(() => existsSync(join(dir, 'theirs')), { timeout: 5_000 }).toBe(true);
  expect(listed()).toEqual(['theirs']);
  expect(tmux('show-options', '-gwv', 'remain-on-exit')).toBe('on');
});
