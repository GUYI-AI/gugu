import { expect, it } from 'vitest';
import { shortenPath } from './session-row';

it('shows the last two Windows components without splitting literal POSIX backslashes', () => {
  expect(shortenPath('C:\\work\\alpha\\repo', '?')).toBe('…/alpha/repo');
  expect(shortenPath('\\\\host\\share\\beta\\repo\\', '?')).toBe('…/beta/repo');
  expect(shortenPath('d:\\work/mixed\\repo', '?')).toBe('…/mixed/repo');
  expect(shortenPath('/work/a\\b/repo', '?')).toBe('…/a\\b/repo');
  expect(shortenPath('C:\\repo', '?')).toBe('C:\\repo');
  expect(shortenPath('/work/repo', '?')).toBe('/work/repo');
  expect(shortenPath(null, '?')).toBe('?');
});
