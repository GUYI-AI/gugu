import { describe, expect, it } from 'vitest';
import { getAgentInstallErrorPresentation } from './agent-install';

// A managed install that cannot reach its source fails outside mise: the installer's log is only the cause itself.
describe('a failed managed install', () => {
  const cause = 'Failed to install http:gugu-codex@0.174.0: error sending request: tcp connect error: Connection refused (os error 61)';

  it('says a sentence, and puts the raw error in the details once', () => {
    const shown = getAgentInstallErrorPresentation({ type: 'command-failed', message: 'Managed installation failed.', cause, output: cause });
    expect(shown.message).toBe('Installation did not finish. Check your network and permissions, then try again.');
    expect(shown.diagnostic).toBe(cause);
  });

  it('keeps the cause in the details when the log does not say it', () => {
    const shown = getAgentInstallErrorPresentation({ type: 'command-failed', message: 'Managed installation failed.', cause, output: 'WARN retrying', stage: 'download' });
    expect(shown.diagnostic).toBe(`${cause}\n\nWARN retrying\n\nFailed at stage: download`);
  });
});
