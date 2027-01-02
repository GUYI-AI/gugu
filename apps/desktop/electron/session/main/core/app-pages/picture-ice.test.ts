import { expect, it, vi } from 'vitest';
import { peerServers } from './picture-ice';

const stun = { urls: ['stun:turn.example:3478'] };
const turn = { urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' };
const relay = { urls: 'turn:127.0.0.1:45678?transport=tcp', username: 'gugu', credential: 'c' };
const account = vi.fn(async () => [stun, turn]);
const both = (servers: RTCIceServer[]) => ({ source: servers, viewer: servers });

it('keeps the account TURN servers away from a viewer watching over its SSH link, whether or not its relay runs', async () => {
  expect(await peerServers(relay, false, account)).toEqual(both([stun, relay]));
  expect(await peerServers(relay, true, account)).toEqual(both([stun, relay]));
  expect(await peerServers(null, true, account)).toEqual(both([stun]));
});

it('gives every other viewer the account servers; a source added over SSH keeps to STUN itself', async () => {
  expect(await peerServers(undefined, false, account)).toEqual(both([stun, turn]));
  expect(await peerServers(undefined, true, account)).toEqual({ source: [stun], viewer: [stun, turn] });
});

it('goes on with the relay alone where the backend cannot be reached from that computer', async () => {
  const unreachable = async (): Promise<RTCIceServer[]> => { throw new Error('offline'); };
  expect(await peerServers(relay, true, unreachable)).toEqual(both([relay]));
  await expect(peerServers(undefined, false, unreachable)).rejects.toThrow('offline');
});
