import { describe, expect, it } from 'vitest';
import { sessionAppPageLoadFailure } from './session-page-load-error';

describe('a failed page load as the built-in browser reports it', () => {
  it('reads the names Chrome puts on its error page into Electron codes', () => {
    expect(sessionAppPageLoadFailure('net::ERR_CERT_AUTHORITY_INVALID')).toEqual({ errorCode: -202, errorDescription: 'ERR_CERT_AUTHORITY_INVALID' });
    expect(sessionAppPageLoadFailure('ERR_CONNECTION_REFUSED')).toEqual({ errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED' });
    expect(sessionAppPageLoadFailure(' ERR_NAME_NOT_RESOLVED\n')).toEqual({ errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED' });
  });

  it('treats a bodyless HTTP error response as the built-in browser does', () => {
    expect(sessionAppPageLoadFailure('HTTP ERROR 502')).toEqual({ errorCode: -379, errorDescription: 'ERR_HTTP_RESPONSE_CODE_FAILURE' });
  });

  it('keeps the name of an error it has no code for, with the generic failure code', () => {
    expect(sessionAppPageLoadFailure('net::ERR_SOMETHING_NEW')).toEqual({ errorCode: -2, errorDescription: 'ERR_SOMETHING_NEW' });
    expect(sessionAppPageLoadFailure('')).toEqual({ errorCode: -2, errorDescription: 'ERR_FAILED' });
    expect(sessionAppPageLoadFailure('Your connection is not private')).toEqual({ errorCode: -2, errorDescription: 'ERR_FAILED' });
  });
});
