import { describe, expect, it } from 'vitest';
import { quotePowerShell } from './powershell-quote';

describe('quotePowerShell', () => {
  it('doubles every character PowerShell reads as a single quote, and nothing else', () => {
    expect(quotePowerShell("a'b‘c’d‚e‛f")).toBe("'a''b‘‘c’’d‚‚e‛‛f'");
    expect(quotePowerShell('C:\\Users\\张三 $x `y “z”')).toBe("'C:\\Users\\张三 $x `y “z”'");
  });
});
