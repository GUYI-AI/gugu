import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppState, readStateFile, writeStateFile } from '../../../../apps/desktop/electron/app-state';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'app-state-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('desktop app-state wiring', () => {
  it('resolves userData when each read or write happens', () => {
    const alternate = mkdtempSync(join(dir, 'alternate-'));
    let userData = dir;
    const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8');
    const start = source.indexOf('const { readAppState, writeAppState } = createAppState(');
    const end = source.indexOf('const {\n  readWindowTone,', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const { outputText } = ts.transpileModule(source.slice(start, end) + '\n;({ readAppState, writeAppState })', {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    });
    const state = runInNewContext(outputText, {
      app: { getPath: (name: string) => {
        expect(name).toBe('userData');
        return userData;
      } },
      createAppState,
    }) as { readAppState: () => unknown; writeAppState: (value: Record<string, unknown>) => void };

    state.writeAppState({ windowTone: 'dark' });
    userData = alternate;
    expect(state.readAppState()).toEqual({});
    state.writeAppState({ windowTone: 'light' });
    expect(state.readAppState()).toEqual({ windowTone: 'light' });
    userData = dir;
    expect(state.readAppState()).toEqual({ windowTone: 'dark' });
  });
});

describe('app-state file', () => {
  it('reads a corrupt or non-object file as empty instead of blocking startup', () => {
    const file = join(dir, 'app-state.json');
    expect(readStateFile(file)).toEqual({});
    writeFileSync(file, '{"windowTone":');
    expect(readStateFile(file)).toEqual({});
    writeFileSync(file, 'null');
    expect(readStateFile(file)).toEqual({});
  });

  it('读不动(不是「还没写过」)照实抛,不静默当默认值', () => {
    // 目录当文件读:任何平台都会失败,且不是 ENOENT。
    expect(() => readStateFile(dir)).toThrow();
  });

  it('round-trips and never leaves its temp file behind', () => {
    const file = join(dir, 'app-state.json');
    writeStateFile(file, { windowTone: 'dark' });
    expect(readStateFile(file)).toEqual({ windowTone: 'dark' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ windowTone: 'dark' });
    expect(readdirSync(dir)).toEqual(['app-state.json']);
  });
});
