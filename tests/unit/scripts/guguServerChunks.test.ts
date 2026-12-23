import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chunkLoads, NON_CHUNK_LOADS, serverChunks } from '../../../scripts/gugu-server/server-chunks.mts';

// The server package carries every entry but the window's and what they load (scripts/gugu-server/server-chunks.mts).
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'gugu-server-chunks-'));
  scratch.push(dir);
  const withExceptions = { ...Object.fromEntries(NON_CHUNK_LOADS.map(load => [load.file, `${load.text};\n`])), ...files };
  for (const [name, source] of Object.entries(withExceptions)) writeFileSync(join(dir, name), source);
  mkdirSync(join(dir, 'runtime'));
  return dir;
}

describe('serverChunks', () => {
  it('leaves out the window entry and what only it loads, statically or through a literal dynamic import', () => {
    const dir = dist({
      'main.js': 'require("./shared-a1.js");\nPromise.resolve().then(() => require("./desktop-b2.js"));\n',
      'server.js': 'require("./shared-a1.js");\nimport("./lazy-c3.js");\n',
      'git-status.js': 'require("./worker-d4.js");\n',
      'shared-a1.js': 'module.exports = 1;\n',
      'desktop-b2.js': 'require("./leveldb-e5.js");\n',
      'leveldb-e5.js': 'const root = require$1.resolve("better-sqlite3");\n',
      'lazy-c3.js': 'Promise.resolve().then(() => require("./later-f6.js"));\n',
      'later-f6.js': '\n',
      'worker-d4.js': '\n',
    });
    const { files, omitted } = serverChunks(dir);
    expect(omitted).toEqual(['desktop-b2.js', 'leveldb-e5.js', 'main.js']);
    expect(files).toEqual(expect.arrayContaining(['server.js', 'shared-a1.js', 'lazy-c3.js', 'later-f6.js', 'git-status.js', 'worker-d4.js']));
    expect(files).not.toContain('desktop-b2.js');
  });

  it('carries a chunk the server reaches even when the window reaches it too', () => {
    const dir = dist({
      'main.js': 'require("./both-a1.js");\n',
      'server.js': 'Promise.resolve().then(() => require("./both-a1.js"));\n',
      'both-a1.js': '\n',
    });
    expect(serverChunks(dir).files).toContain('both-a1.js');
  });

  it('stops on a load it cannot tell: a computed path or a variable', () => {
    expect(() => chunkLoads('x.js', 'import(path.join(__dirname, name));\n')).toThrow(/x\.js:1: loads a target that is not a literal/);
    expect(() => chunkLoads('x.js', 'const m = require(name);\n')).toThrow(/not a literal/);
    expect(() => chunkLoads('x.js', 'require(`./${name}.js`);\n')).toThrow(/not a literal/);
    expect(() => chunkLoads('x.js', 'const m = _require$2(name);\n')).toThrow(/not a literal/);
  });

  it('does not take a method named require / import, generated code in a string, or a property for a load', () => {
    const source = [
      'class Registry {', '\trequire(browserId) {', '\t\treturn this.target(browserId);', '\t}',
      '\tasync require(sessionId, generation) {', '\t}', '\timport(owner, source, row) {', '\t}', '}',
      'uri.code = "require(\\"ajv/dist/runtime/uri\\").default";',
      'registry.require(id); host.import(x);',
      'const a = require("ajv"); const b = require("node:fs");',
    ].join('\n');
    expect(chunkLoads('x.js', source)).toEqual([]);
  });

  it('carries everything of a server package, which has no window entry left', () => {
    const dir = dist({ 'server.js': 'require("./shared-a1.js");\n', 'shared-a1.js': '\n' });
    expect(serverChunks(dir)).toEqual({ files: expect.arrayContaining(['server.js', 'shared-a1.js']), omitted: [] });
  });

  it('stops when a file loads a chunk the build does not have, or the window entry is loaded by something', () => {
    expect(() => serverChunks(dist({ 'main.js': '\n', 'server.js': 'require("./gone-a1.js");\n' }))).toThrow(/loads \.\/gone-a1\.js, which the build does not have/);
    expect(() => serverChunks(dist({ 'main.js': '\n', 'server.js': 'require("./main.js");\n' }))).toThrow(/main\.js is not an entry/);
  });

  it('takes a declared non-chunk load only with its exact text, and stops when the text is gone', () => {
    const [load] = NON_CHUNK_LOADS;
    expect(chunkLoads(load!.file, `${load!.text}.then(run);\n`)).toEqual([]);
    expect(() => chunkLoads('other.js', `${load!.text};\n`)).toThrow(/not a literal/);
    expect(() => chunkLoads(load!.file, 'void 0;\n')).toThrow(/no longer contains/);
  });
});
