import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { homeSwapLaunchScript } from './home-swap';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const launch = (person: string, shadow: string, command: string) =>
  execFileSync('/bin/sh', ['-c', homeSwapLaunchScript('GUGU_FIXTURE_HOME'), '/bin/sh', '-c', command],
    { env: { PATH: '/usr/bin:/bin', HOME: person, GUGU_FIXTURE_HOME: shadow }, encoding: 'utf8' });

it.skipIf(process.platform === 'win32')('links the person\'s keychains, ssh and git configuration into every home it swaps to, and keeps the harness\'s own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'home-swap-'));
  roots.push(root);
  const person = join(root, 'person');
  await mkdir(join(person, '.ssh'), { recursive: true });
  await writeFile(join(person, '.ssh', 'config'), 'Host example\n');
  await writeFile(join(person, '.gitconfig'), '[user]\n\tname = Person\n');
  await mkdir(join(person, 'Library', 'Keychains'), { recursive: true });
  await writeFile(join(person, 'Library', 'Keychains', 'login.keychain-db'), 'keychain');
  // The managed home and an account's own home: the launcher runs in either.
  for (const shadow of [join(root, 'managed'), join(root, 'account-1')]) {
    await mkdir(join(shadow, '.config', 'git'), { recursive: true });
    await writeFile(join(shadow, '.config', 'git', 'config'), 'harness own\n');
    expect(launch(person, shadow, 'printf %s "$HOME"')).toBe(shadow);
    expect(await readFile(join(shadow, '.ssh', 'config'), 'utf8')).toBe('Host example\n');
    expect(await readFile(join(shadow, '.gitconfig'), 'utf8')).toBe('[user]\n\tname = Person\n');
    expect(await readFile(join(shadow, 'Library', 'Keychains', 'login.keychain-db'), 'utf8')).toBe('keychain');
    expect(await readFile(join(shadow, '.config', 'git', 'config'), 'utf8')).toBe('harness own\n');
  }
});
