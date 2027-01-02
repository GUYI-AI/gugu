import { expect, it, vi } from 'vitest';
import { viewerIceServers } from './picture-ice';

const stun = { urls: ['stun:turn.example:3478'] };
const turn = { urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' };
const relay = { urls: 'turn:127.0.0.1:45678?transport=tcp', username: 'gugu', credential: 'c' };

it('keeps the account TURN servers away from video with a computer added over SSH', async () => {
  const account = vi.fn(async () => [stun, turn]);
  expect(await viewerIceServers(undefined, false, account)).toEqual([stun, turn]);
  expect(await viewerIceServers(relay, false, account)).toEqual([stun, relay]);
  expect(await viewerIceServers(relay, true, account)).toEqual([stun, relay]);
  expect(await viewerIceServers(undefined, true, account)).toEqual([stun]);
});

it('goes on with the relay alone where the backend cannot be reached from that computer', async () => {
  const unreachable = async (): Promise<RTCIceServer[]> => { throw new Error('offline'); };
  expect(await viewerIceServers(relay, true, unreachable)).toEqual([relay]);
  await expect(viewerIceServers(undefined, false, unreachable)).rejects.toThrow('offline');
});
