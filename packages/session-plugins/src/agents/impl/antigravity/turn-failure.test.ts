import { describe, expect, it } from 'vitest';
import { antigravityFailureFromAgentMessage } from './turn-failure';

describe('antigravityFailureFromAgentMessage', () => {
  it('reads the failure agy 1.6.4 sends as a whole warning chunk', () => {
    expect(antigravityFailureFromAgentMessage(
      '\n⚠ Unable to process input: the file or media data is empty, corrupted, or malformed.\n',
    )).toBe('Unable to process input: the file or media data is empty, corrupted, or malformed.');
  });

  it('keeps a model reply that only starts with the warning sign', () => {
    expect(antigravityFailureFromAgentMessage('⚠ Back up the database before running this.')).toBeNull();
    expect(antigravityFailureFromAgentMessage('⚠ Back up first.\n')).toBeNull();
    expect(antigravityFailureFromAgentMessage('\n⚠ Back up first')).toBeNull();
  });

  it('still reads the earlier wording', () => {
    expect(antigravityFailureFromAgentMessage('Agent execution error: code 400')).toBe('Agent execution error: code 400');
  });
});
