import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRealElectronFixture } from '../test-support/real-electron-fixture';

const electron = process.env.GUGU_BROWSER_REAL_ELECTRON;
const desktop = path.join(process.cwd(), 'apps/desktop');
let temporary = '';
let fixture: ReturnType<typeof startRealElectronFixture> | undefined;
let result: Record<string, unknown>;

describe.skipIf(!electron)('what a tab asks of a viewer acting on it, with real Electron', () => {
  beforeAll(async () => {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-remote-hand-'));
    const entry = path.join(temporary, 'main.cjs');
    await build({
      entryPoints: [path.join(desktop, 'electron/session/main/core/browser/test-support/page-remote-hand-electron.ts')],
      outfile: entry, bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
      plugins: [{ name: 'gugu-paths', setup(builder) {
        builder.onResolve({ filter: /^@main\/lib\/logger$/ }, () => ({ path: 'logger', namespace: 'stub' }));
        builder.onResolve({ filter: /^@(shared|main)\// }, ({ path: imported }) => ({ path: path.join(desktop, imported.startsWith('@shared/')
          ? `src/session/shared/${imported.slice(8)}.ts` : `electron/session/main/${imported.slice(6)}.ts`) }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const log={info(){},warn(){},error(){},debug(){}}' }));
      } }],
    });
    const env: NodeJS.ProcessEnv = { ...process.env, GUGU_HOME: path.join(temporary, 'home'), GUGU_USER_DATA_DIR: path.join(temporary, 'user-data') };
    fs.mkdirSync(env.GUGU_HOME!, { recursive: true });
    fs.mkdirSync(env.GUGU_USER_DATA_DIR!, { recursive: true });
    delete env.ELECTRON_RUN_AS_NODE;
    fixture = startRealElectronFixture({ name: 'remote-hand', executable: electron!, args: [entry], env,
      reportDirectory: process.env.GUGU_BROWSER_PROBE_REPORT_DIR });
    const { code, stdout, stderr } = await fixture.result;
    expect(code, stdout + '\n' + stderr).toBe(0);
    const line = stdout.split('\n').find(one => one.startsWith('REMOTE_HAND_RESULT='));
    expect(line, stdout + '\n' + stderr).toBeDefined();
    result = JSON.parse(line!.slice('REMOTE_HAND_RESULT='.length));
  }, 60_000);
  afterAll(async () => {
    await fixture?.dispose();
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  });

  it('goes to the viewer after their press, and nothing opens on this screen', () => {
    expect(result).toMatchObject({
      menuWentAway: true, fileAsked: ['file'], printAsked: ['print'], printReturned: true,
      confirmAsked: 'Go on?', confirmAnswered: true, shownHereWhileTheirs: 0,
    });
  });
  it('comes back with the next press here, by the person or the agent', () => {
    expect(result).toMatchObject({
      // The dialog they had not answered is taken from them and shown here.
      handedBack: ['confirm', null], shownHereAfterHandBack: 1, printRestored: true, askedOfNobody: null, agentTookIt: null,
    });
  });
});
