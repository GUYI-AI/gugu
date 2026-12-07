import { describe, expect, it } from 'vitest';
import { antigravityFailureFromAgentMessage } from './turn-failure';

// Samples follow Orca's tests for the same agy lines (stablyai/orca, MIT).
describe('agy acp failure notices', () => {
  it('a framed executor error fails the turn with Google\'s sentence first', () => {
    const failure = antigravityFailureFromAgentMessage(
      '\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[reason:API_KEY_INVALID]]\n');
    expect(failure?.split('\n')[0]).toBe('Google rejected the API key: API key not valid. Please pass a valid API key.');
    expect(failure).toContain('Status: INVALID_ARGUMENT');
  });
  it.each([
    '\n⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials.\n',
    '\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted.\n',
    '\n⚠ request failed (code 503): upstream unavailable\n',
    '\n⚠ There was a network issue connecting to the server, please try again.\n',
  ])('a framed provider notice fails the turn: %j', (chunk) => {
    expect(antigravityFailureFromAgentMessage(chunk)).toBe(chunk.trim());
  });
  it('quota and verification notices fail the turn', () => {
    expect(antigravityFailureFromAgentMessage('⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h30m0s.'))
      .toMatch(/^⚠ Individual quota reached/);
    expect(antigravityFailureFromAgentMessage('⚠️ Verification Required')).toMatch(/Verification Required/);
  });
  it('the model\'s own prose that quotes a warning is a reply', () => {
    expect(antigravityFailureFromAgentMessage('⚠ UNAUTHENTICATED (code 401): means your token expired.\n\nTry signing in again.')).toBeNull();
    expect(antigravityFailureFromAgentMessage('The error ⚠ RESOURCE_EXHAUSTED (code 429) means quota.')).toBeNull();
  });
  it('the legacy server\'s sentences still fail the turn', () => {
    expect(antigravityFailureFromAgentMessage('Agent execution error: boom')).toBe('Agent execution error: boom');
  });
});
