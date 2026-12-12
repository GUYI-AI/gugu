import { describe, expect, it } from 'vitest';
import { miseFailure } from '../../../../foundation/mise-process';

// Captured from the bundled mise 2026.9.18 on Windows 11 (unresolvable host, wrong checksum, unwritable install dir).
const TAIL = 'mise ERROR Version: 2026.9.18 windows-x64 (2026-09-30)\nmise ERROR Run with --verbose or MISE_VERBOSE=1 for more information\n';

describe('miseFailure', () => {
  it('takes the error chain before the fixed tail and drops progress lines', () => {
    const stderr = 'mise by @jdx – installing 1 tool\n'
      + 'mise ✗ http:gugu-codex@0.173.0-official-d7b9  56ms · failed: error sending request\n'
      + 'mise ████████████████ 1/1 · installed 0 tools · 1 failed in 105ms\n'
      + 'mise ERROR Failed to install http:gugu-codex@0.173.0-official-d7b9: error sending request: client error (Connect): dns error: No such host is known. (os error 11001)\n'
      + TAIL;
    expect(miseFailure(stderr)).toEqual({
      cause: 'Failed to install http:gugu-codex@0.173.0-official-d7b9: error sending request: client error (Connect): dns error: No such host is known. (os error 11001)',
      log: 'ERROR Failed to install http:gugu-codex@0.173.0-official-d7b9: error sending request: client error (Connect): dns error: No such host is known. (os error 11001)',
    });
  });

  it('keeps a record\'s continuation lines and joins chain links like anyhow', () => {
    const checksum = 'mise ███░░░░░░░░░░░░░ 0/1 · 115.0s\n'
      + '  http:gugu-codex@0.173.0  extracting  59.0s\n'
      + 'mise ERROR Failed to install http:gugu-codex@0.173.0: Checksum mismatch for file C:\\d\\codex.tgz:\n'
      + 'Expected: sha512:00b9\nActual:   sha512:d7b9\n' + TAIL;
    expect(miseFailure(checksum).cause).toBe('Failed to install http:gugu-codex@0.173.0: Checksum mismatch for file C:\\d\\codex.tgz:\nExpected: sha512:00b9\nActual:   sha512:d7b9');

    const denied = 'mise ERROR failed to scan C:\\m\\installs\\http-gugu-codex\n'
      + 'mise WARN failed to scan C:\\m\\installs\\http-gugu-codex: Access is denied. (os error 5)\n'
      + 'mise ERROR failed to scan C:\\m\\installs\\http-gugu-codex\n'
      + 'mise ERROR Access is denied. (os error 5)\n' + TAIL;
    expect(miseFailure(denied)).toEqual({
      cause: 'failed to scan C:\\m\\installs\\http-gugu-codex: Access is denied. (os error 5)',
      log: 'ERROR failed to scan C:\\m\\installs\\http-gugu-codex\n'
        + 'WARN failed to scan C:\\m\\installs\\http-gugu-codex: Access is denied. (os error 5)\n'
        + 'ERROR failed to scan C:\\m\\installs\\http-gugu-codex\n'
        + 'ERROR Access is denied. (os error 5)',
    });
  });

  it('reports no cause when mise did not end with its own error report', () => {
    expect(miseFailure('mise ████ 0/1 · 3.0s\nthread main panicked at src/x.rs:1\n')).toEqual({ cause: null, log: '' });
  });
});
