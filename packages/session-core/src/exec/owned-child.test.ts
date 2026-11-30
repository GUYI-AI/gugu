import { describe, expect, it } from 'vitest';
import { parseWindowsTreeStop, taskkillFailure, windowsTreeStopScript, WINDOWS_TREE_EXIT_MS } from './owned-child';

// gugu-dev#1838: a failed tree kill on Windows read only "Command failed: …taskkill.exe /PID 1416 /T /F", the same text
// for a refusal and for our own 5 s timeout. The reason has to say which one it was and what taskkill printed.
describe('taskkillFailure', () => {
  it('names our timeout when it killed taskkill', () => {
    expect(taskkillFailure({ killed: true, signal: 'SIGTERM', code: null }, '', ''))
      .toBe('timed out and was killed (SIGTERM); printed nothing');
  });

  it('keeps taskkill exit code and its own words when it refused', () => {
    expect(taskkillFailure({ killed: false, code: 1 }, '', 'ERROR: The process with PID 1416 could not be terminated.\r\nReason: Access is denied.\r\n'))
      .toBe('exit 1; ERROR: The process with PID 1416 could not be terminated.\r\nReason: Access is denied.');
  });

  it('reads the exit status of the synchronous form', () => {
    expect(taskkillFailure({ status: 255 }, Buffer.from('SUCCESS: The process with PID 4960 has been terminated.\r\n'), Buffer.from('')))
      .toBe('exit 255; SUCCESS: The process with PID 4960 has been terminated.');
  });
});

// @@@wdfilter-rundown: a killed tree is stopped only when every member's handle is signalled, against one budget.
describe('windows tree stop', () => {
  it('pins the tree and kills it in one script with the budget it waits for', () => {
    const script = windowsTreeStopScript(1416, WINDOWS_TREE_EXIT_MS);
    expect(script).toContain('$root = 1416; $budget = 60000');
    // handles are opened before taskkill runs, then waited on
    expect(script.indexOf('GetProcessById')).toBeLessThan(script.indexOf('taskkill.exe'));
    expect(script.indexOf('taskkill.exe')).toBeLessThan(script.indexOf('WaitForExit'));
  });

  it('refuses a pid or budget that is not a plain integer', () => {
    expect(() => windowsTreeStopScript(0, 1000)).toThrow();
    expect(() => windowsTreeStopScript(12.5, 1000)).toThrow();
    expect(() => windowsTreeStopScript(12, -1)).toThrow();
  });

  it('reads the result, including the one-element arrays ConvertTo-Json collapses', () => {
    expect(parseWindowsTreeStop('{"tree":[1416,2200],"taskkillExit":0,"taskkill":"SUCCESS","stillRunning":[]}\r\n'))
      .toEqual({ tree: [1416, 2200], taskkillExit: 0, taskkill: 'SUCCESS', stillRunning: [] });
    expect(parseWindowsTreeStop('noise\n{"tree":1416,"taskkillExit":128,"taskkill":"","stillRunning":1416}'))
      .toEqual({ tree: [1416], taskkillExit: 128, taskkill: '', stillRunning: [1416] });
  });

  it('fails loudly on output that is not a result', () => {
    expect(() => parseWindowsTreeStop('')).toThrow('empty output');
    expect(() => parseWindowsTreeStop('{"tree":["x"],"stillRunning":[]}')).toThrow('not a pid');
  });
});
