import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { networkInterfaces } from 'node:os';

/**
 * This computer, the local network, and what belongs to neither. 198.18.0.0/15 is not here: proxies such as Clash answer
 * every name with an address of it.
 */
export const NOT_INTERNET = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/3',
  '::/127', 'fc00::/7', 'fe80::/10', 'ff00::/8'];
const local = new BlockList();
for (const range of NOT_INTERNET) {
  const [address, bits] = range.split('/') as [string, string];
  local.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}

/** Whether this is a place on the internet, told by every address it has: the same place has many names. */
export async function onInternet(host: string): Promise<boolean> {
  const found = await lookup(host.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
  const own = Object.values(networkInterfaces()).flatMap((all) => all ?? []).map(({ address }) => address);
  return found.length > 0 && !found.some(({ address, family }) => own.includes(address) || local.check(address, family === 6 ? 'ipv6' : 'ipv4'));
}
