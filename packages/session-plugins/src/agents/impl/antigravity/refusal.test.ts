import { describe, expect, it } from 'vitest';
import { agyRefusals } from './refusal';
import { REFUSED_QUOTA, VERIFY_LINK } from './refusal.fixture';

describe('a request Google refused, from agy’s log', () => {
  it('reads Google’s sentence and the page it gave', () => {
    expect(agyRefusals(`I1226 before\n${REFUSED_QUOTA}W1226 after\n`))
      .toEqual([{ method: 'retrieveUserQuotaSummary', message: 'Verify your account to continue.', helpLink: VERIFY_LINK }]);
    expect(agyRefusals(REFUSED_QUOTA.replaceAll('\n', '\r\n'))).toHaveLength(1);
  });

  it.each([
    'https://accounts.google.com.example.net/verify',
    'https://accounts.google.com@example.net/verify',
    'https://examplegoogle.com/verify',
    'https://sites.google.com/view/verify',
    'https://www.google.com/url?q=https://example.net/verify',
    'http://accounts.google.com/verify',
    'file:///etc/passwd',
    'not a url',
  ])('keeps the sentence and offers no button for %s', (url) => {
    const refused = REFUSED_QUOTA.replace(/"url": "https:\/\/accounts[^"]*"/, `"url": "${url}"`);
    expect(agyRefusals(refused)).toEqual([{ method: 'retrieveUserQuotaSummary', message: 'Verify your account to continue.' }]);
  });

  it('is only a refusal when it is a 403, and only once the whole body is written', () => {
    expect(agyRefusals(REFUSED_QUOTA.replace('"code": 403', '"code": 429'))).toEqual([]);
    expect(agyRefusals(REFUSED_QUOTA.slice(0, REFUSED_QUOTA.length / 2))).toEqual([]);
  });
});
