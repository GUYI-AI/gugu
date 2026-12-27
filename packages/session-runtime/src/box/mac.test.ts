import { expect, it } from 'vitest';
import { mac } from './mac';

it.each([`'"'"'`, `'\\''`])('closes what the profile leaves open, after all it says, however the quotes in it (%s) are written', (quote) => {
  const [shell, , command] = mac.closed(['/bin/sh', '-c', `env A=1 sandbox-exec -p '(version 1)\n(allow ${quote}x${quote})' bash -c 'echo '`]);
  expect(shell).toBe('/bin/sh');
  expect(command).toBe(`env A=1 sandbox-exec -p '(version 1)\n(allow ${quote}x${quote})\n(deny process-info*)\n(allow process-info* (target same-sandbox))\n(allow process-info* (target self))\n(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))\n' bash -c 'echo '`);
});

it('fails when there is no profile to close', () => { expect(() => mac.closed(['/bin/true'])).toThrow('no profile'); });
