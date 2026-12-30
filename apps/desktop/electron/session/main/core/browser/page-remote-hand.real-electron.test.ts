import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRealElectronFixture } from '../test-support/real-electron-fixture';

const electron = process.env.GUGU_BROWSER_REAL_ELECTRON;
const desktop = path.join(process.cwd(), 'apps/desktop');
/** Runs `test-support/<name>.ts` inside Electron and reads what it printed as `<marker>=`. */
function inElectron(name: string, marker: string, replaced = ['browser-webcontents-registry', 'browser-page-runtime', 'agent-browser-state', 'held-task-page']) {
  let temporary = '';
  let fixture: ReturnType<typeof startRealElectronFixture> | undefined;
  const result: Record<string, unknown> = {};
  beforeAll(async () => {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-remote-hand-'));
    const entry = path.join(temporary, 'main.cjs');
    await build({
      entryPoints: [path.join(desktop, `electron/session/main/core/browser/test-support/${name}.ts`)],
      outfile: entry, bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
      plugins: [{ name: 'gugu-paths', setup(builder) {
        builder.onResolve({ filter: /^@main\/lib\/logger$/ }, () => ({ path: 'logger', namespace: 'stub' }));
        // The app's own register of its tabs and their drawing: the driver hands the screen its page.
        builder.onResolve({ filter: new RegExp(`^\\./(${replaced.join('|')})$`) },
          ({ path: imported }) => ({ path: imported.slice(2), namespace: 'stub' }));
        builder.onResolve({ filter: /^@(shared|main)\// }, ({ path: imported }) => ({ path: path.join(desktop, imported.startsWith('@shared/')
          ? `src/session/shared/${imported.slice(8)}.ts` : `electron/session/main/${imported.slice(6)}.ts`) }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path: stubbed }) => ({ contents: ({
          logger: 'export const log={info(){},warn(){},error(){},debug(){}}',
          'browser-webcontents-registry': 'export const browserWebContentsRegistry={browsersOfSession:()=>[{browserId:"tab",webContents:globalThis.watchedPage}]}',
          'browser-page-runtime': 'export const acquireBrowserPage=()=>undefined',
          'agent-browser-state': 'export const agentBrowserStateOf=()=>"idle"',
          'held-task-page': 'export const heldTaskPage=()=>undefined',
        })[stubbed]! }));
      } }],
    });
    const env: NodeJS.ProcessEnv = { ...process.env, GUGU_HOME: path.join(temporary, 'home'), GUGU_USER_DATA_DIR: path.join(temporary, 'user-data') };
    fs.mkdirSync(env.GUGU_HOME!, { recursive: true });
    fs.mkdirSync(env.GUGU_USER_DATA_DIR!, { recursive: true });
    delete env.ELECTRON_RUN_AS_NODE;
    fixture = startRealElectronFixture({ name, executable: electron!, args: [entry], env,
      reportDirectory: process.env.GUGU_BROWSER_PROBE_REPORT_DIR });
    const { code, stdout, stderr } = await fixture.result;
    expect(code, stdout + '\n' + stderr).toBe(0);
    const line = stdout.split('\n').find(one => one.startsWith(`${marker}=`));
    expect(line, stdout + '\n' + stderr).toBeDefined();
    Object.assign(result, JSON.parse(line!.slice(marker.length + 1)));
  }, 60_000);
  afterAll(async () => {
    await fixture?.dispose();
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  });
  return result;
}

describe.skipIf(!electron)('what a tab asks of a viewer acting on it, with real Electron', () => {
  const result = inElectron('page-remote-hand-electron', 'REMOTE_HAND_RESULT');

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

describe.skipIf(!electron)('a viewer\'s input to a tab nobody drives, with real Electron', () => {
  const result = inElectron('native-screen-input-electron', 'SCREEN_INPUT_RESULT');

  it('reaches the frame of another site, in order, and no shortcut of this app', () => {
    expect(result).toMatchObject({ typedInFrame: 'typed', enterThenText: 'a\nb', menuShortcutRan: 0, takenForPressHere: 0 });
  });
  it('takes what is cut there without touching this computer\'s clipboard', () => {
    // More than is carried stays where it is.
    expect(result).toMatchObject({ tooLong: null, cutInFrame: 'typed', leftInFrame: '', clipboardHere: 'mine' });
  });
  it('keeps the file box off this screen, also after a driver came and went', () => {
    expect(result).toMatchObject({ fileAsked: ['file'], driverRan: 2, fileAskedAfterDriver: ['file'], stillAttached: false });
  });
});

describe.skipIf(!electron)('the picture of a tab behind others, with real Electron', () => {
  // The app's own drawing of its tabs, which keeps the page painting.
  const result = inElectron('native-screen-frames-electron', 'SCREEN_FRAMES_RESULT', ['browser-webcontents-registry', 'agent-browser-state', 'held-task-page']);

  it('comes on every change and only then, across loads, frames of another site and a driver', () => {
    expect(result).toEqual({ size: '600x400', background: [true, true], afterLoad: [true, true], stillFrames: 0,
      whileDriven: [true, true], afterDriver: [true, true], driverHeardFrames: 0 });
  });
});
