import { describe, expect, it } from 'vitest';
import { taskkillFailure } from './owned-child';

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
