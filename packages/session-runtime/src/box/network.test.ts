import { networkInterfaces } from 'node:os';
import { expect, it } from 'vitest';
import { onInternet } from './network';

const mine = Object.values(networkInterfaces()).flatMap((all) => all ?? []).map(({ address }) => address);

it.each(['127.0.0.1', 'localhost', '[::1]', '0.0.0.0', '[::ffff:127.0.0.1]', '2130706433', '127.1', '169.254.169.254', '10.1.2.3', '192.168.1.1', '172.20.0.1', '[fe80::1]', '[fd00::1]', ...mine, 'no-such-place.invalid'])(
  'nothing on this computer or its network, however it is named: %s', async (host) => { expect(await onInternet(host)).toBe(false); });

it.each(['93.184.215.14', '[2606:4700::1111]', '198.18.0.7'])('the internet, and what a local proxy answers for it: %s', async (host) => { expect(await onInternet(host)).toBe(true); });
