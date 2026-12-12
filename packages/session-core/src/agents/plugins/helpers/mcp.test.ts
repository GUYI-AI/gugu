import { expect, it, vi } from 'vitest';
import type { PluginFs } from '../../runtime/fs';
import { passthroughMcpAdapter } from './mcp';

const adapter = passthroughMcpAdapter('settings.jsonc');
const entry = '"remove.me": {"command":"old"}';
const keep = '"keep" : { "command": "echo" }';

function fixture(content: string) {
  return {
    mcpWriteScope: 'owned',
    read: async () => content,
    write: vi.fn<PluginFs['write']>(),
    delete: vi.fn(),
    list: vi.fn(),
    exists: vi.fn(),
  } satisfies PluginFs;
}

it.each([
  [`${entry},\n    // keep this\n    ${keep},`, `\n    // keep this\n    ${keep},`],
  [`${keep}, /* keep this */ ${entry}`, `${keep} /* keep this */ `],
  [`${entry},`, ''],
])('removes only the owned JSONC entry and its separator: %s', async (before, after) => {
  const wrap = (body: string) => `{\n  // options\n  "mcpServers": {${body}},\n  "flags": [1,2,],\n}\n`;
  const fs = fixture(wrap(before));
  await adapter.removeServer(fs, 'remove.me');
  expect(fs.write).toHaveBeenCalledExactlyOnceWith('settings.jsonc', wrap(after));
});

it('propagates a failed removal write rather than treating it as a parse error', async () => {
  const fs = fixture(`{"mcpServers":{${entry}}}`);
  const error = new Error('disk full');
  fs.write.mockRejectedValue(error);
  await expect(adapter.removeServer(fs, 'remove.me')).rejects.toBe(error);
});

it('still rejects removal without an owned scope', async () => {
  const fs = fixture(`{"mcpServers":{${entry}}}`);
  await expect(adapter.removeServer({ ...fs, mcpWriteScope: undefined }, 'remove.me')).rejects.toThrow(/read-only/);
  expect(fs.write).not.toHaveBeenCalled();
});

it.each([`{"mcpServers":{${keep}}}`, `{"mcpServers":{${entry}}`])('does not write missing or malformed entries: %s', async content => {
  const fs = fixture(content);
  await adapter.removeServer(fs, 'remove.me');
  expect(fs.write).not.toHaveBeenCalled();
});
