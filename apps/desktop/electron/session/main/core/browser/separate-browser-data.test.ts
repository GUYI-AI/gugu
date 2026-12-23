import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hasSeparateBrowserData, removeSeparateBrowserData } from './separate-browser-data';

const electron = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => electron.userData } }));

beforeEach(async () => { electron.userData = await mkdtemp(path.join(tmpdir(), 'gugu-separate-browser-')); });
afterEach(async () => { await rm(electron.userData, { recursive: true, force: true }); });

it('removes the separate Chrome and its profiles and nothing else', async () => {
  await mkdir(path.join(electron.userData, 'Partitions'));
  expect(await hasSeparateBrowserData()).toBe(false);
  // What a cancelled download leaves.
  await mkdir(path.join(electron.userData, 'BrowserKernels'));
  expect(await hasSeparateBrowserData()).toBe(false);

  const profile = path.join(electron.userData, 'StandaloneBrowserProfiles', 'default');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'Cookies'), 'login');
  expect(await hasSeparateBrowserData()).toBe(true);

  await removeSeparateBrowserData();
  expect(await hasSeparateBrowserData()).toBe(false);
  expect(await readdir(electron.userData)).toEqual(['Partitions']);
});
