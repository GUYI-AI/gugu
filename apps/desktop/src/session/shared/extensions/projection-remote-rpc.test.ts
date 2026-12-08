import { expect, it } from 'vitest';
import { PROJECTION_NOT_SENT, PROJECTION_UNCONFIRMED } from './projection-protocol';
import { remoteProjectionInputOutcome } from './projection-remote-rpc';

it('reads the watched computer\'s answer to an input as the page outcome, keeping its failure text for the log', () => {
  expect(remoteProjectionInputOutcome({ status: 'applied' })).toEqual({ outcome: { status: 'applied' } });
  expect(remoteProjectionInputOutcome({ status: 'failed', message: 'Screen capture is paused', uncertain: false }))
    .toEqual({ outcome: { status: 'rejected', reason: PROJECTION_NOT_SENT }, failure: 'Screen capture is paused' });
  expect(remoteProjectionInputOutcome({ status: 'failed', message: 'No receipt', uncertain: true }))
    .toEqual({ outcome: { status: 'unknown', reason: PROJECTION_UNCONFIRMED }, failure: 'No receipt' });
  expect(remoteProjectionInputOutcome({ status: 'failed', message: 'Paused', outcome: { status: 'rejected', reason: 'Paused by the person' } }))
    .toEqual({ outcome: { status: 'rejected', reason: 'Paused by the person' }, failure: 'Paused' });
});
