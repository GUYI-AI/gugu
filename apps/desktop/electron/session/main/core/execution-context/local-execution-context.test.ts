import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runProgram } from '../../../../foundation/run-program';
import { LocalExecutionContext } from './local-execution-context';

vi.mock('../../../../foundation/run-program', () => ({ runProgram: vi.fn(async () => ({ stdout: '2.1.0', stderr: '' })) }));

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'local-context-')); });
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(runProgram).mockClear(); rmSync(dir, { recursive: true, force: true }); });

// Reading the script can take seconds after Windows starts: the thread that starts the program does that too.
it.each(['cmd', 'bat', 'ps1'])('hands a Windows .%s script on as it is, its program not looked up here', async (extension) => {
  const script = path.join(dir, `claude.${extension}`);
  writeFileSync(script, `@"${process.execPath}" %*\r\n`);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
  expect(await new LocalExecutionContext().exec(script, ['--version'], { env: { WORD: 'given' }, timeout: 5000 })).toEqual({ stdout: '2.1.0', stderr: '' });
  expect(runProgram).toHaveBeenCalledExactlyOnceWith(script, ['--version'], expect.objectContaining({ env: { WORD: 'given' }, timeout: 5000 }));
});

it('runs a plain program with the environment given', async () => {
  const { stdout } = await new LocalExecutionContext().exec(process.execPath, ['-e', 'console.log(process.env.WORD)'], { env: { WORD: 'given' } });
  expect(stdout.trim()).toBe('given');
  expect(runProgram).not.toHaveBeenCalled();
});
