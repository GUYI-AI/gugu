import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertMainStaticGraph } from '../../../scripts/build/verify-main-static-graph.mts';

describe('the files the built app opens with', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-static-graph-'));

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function dist(name: string, files: Record<string, string>): string {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    return dir;
  }

  const ENTRY = '"use strict";\nvoid Promise.resolve().then(() => require("./main-app-C1.js"));\n';
  const HOME_READER = '"use strict";\nrequire_main_app.ensureUserBinDirsInPath();\nvar localDependencyManager = new require_shared.HostDependencyManager();\n';

  it('rejects a GUGU_HOME reader that loads with main.ts (@@@4865)', () => {
    const dir = dist('static', {
      'main.js': ENTRY,
      'main-app-C1.js': '"use strict";\nconst workspaceTransfer = require("./activity-ZfG87fjs.js");\n',
      'activity-ZfG87fjs.js': '"use strict";\nrequire("./registry-5u_C33RA.js");\n',
      'registry-5u_C33RA.js': HOME_READER,
    });

    expect(() => assertMainStaticGraph(dir)).toThrowError(/registry-5u_C33RA\.js/);
  });

  it('accepts the same reader when main.ts only reaches it through import()', () => {
    const dir = dist('dynamic', {
      'main.js': ENTRY,
      'main-app-C1.js': '"use strict";\nconst schemas = require("./schemas-BJ6vfLQl.js");\nconst load = () => Promise.resolve().then(() => require("./emdash-main-bridge.js"));\n',
      'schemas-BJ6vfLQl.js': '"use strict";\n',
      'emdash-main-bridge.js': '"use strict";\nconst session = require("./session-app-C2.js");\n',
      'session-app-C2.js': HOME_READER,
    });

    const { main, launch } = assertMainStaticGraph(dir);
    expect(main).toEqual(['main.js', 'main-app-C1.js', 'schemas-BJ6vfLQl.js']);
    expect(launch).toEqual([...main, 'emdash-main-bridge.js', 'session-app-C2.js']);
  });

  it('rejects a server command that would load main.ts with it', () => {
    const files = { 'main.js': ENTRY, 'main-app-C1.js': '"use strict";\n', 'emdash-main-bridge.js': HOME_READER,
      'server-login-C3.js': '"use strict";\nconst main = require("./main-app-C1.js");\n' };
    const load = (file: string) => `Promise.resolve().then(() => require("./${file}"));\n`;

    expect(() => assertMainStaticGraph(dist('server', { ...files, 'server.js': load('main-app-C1.js') }))).not.toThrow();
    expect(() => assertMainStaticGraph(dist('server-twice', { ...files, 'server.js': load('main-app-C1.js').repeat(2) }))).toThrowError(/main-app-C1\.js; they must/);
    expect(() => assertMainStaticGraph(dist('server-through', { ...files, 'server.js': load('main-app-C1.js') + load('server-login-C3.js') }))).toThrowError(/through server-login-C3\.js/);
  });

  it('says so when it can no longer recognise the reader', () => {
    const dir = dist('unknown', { 'main.js': ENTRY, 'main-app-C1.js': '"use strict";\n', 'emdash-main-bridge.js': '"use strict";\n' });

    expect(() => assertMainStaticGraph(dir)).toThrowError(/match nothing in the built app/);
  });

  it('rejects a start that is split into too many files again', () => {
    const pieces = Array.from({ length: 270 }, (_, i) => `piece-${i}.js`);
    const dir = dist('split', {
      'main.js': ENTRY,
      'main-app-C1.js': pieces.map((file) => `require("./${file}");\n`).join(''),
      'emdash-main-bridge.js': HOME_READER,
      ...Object.fromEntries(pieces.map((file) => [file, '"use strict";\n'])),
    });

    expect(() => assertMainStaticGraph(dir)).toThrowError(/273 files to open, 3 over the limit/);
  });
});
