import { expect, it } from 'vitest';
import type { ToolNode } from '@gugu/session-core/acp/client';
import { toolActivationNames } from './tool-activation';

const row = (server: string | undefined, tool: string, toolName?: string) =>
  ({ kind: 'mcp-tool-call', server, tool, toolName }) as unknown as ToolNode;

it('names the rows a live picture stands behind: js, and the two Apps’ own tools in older sessions', () => {
  expect(toolActivationNames(row('gugu', 'js'))).toEqual(['gugu__js']);
  expect(toolActivationNames(row('plugin_gugu-product_gugu', 'js', 'mcp__plugin_gugu-product_gugu__js'))).toEqual(['plugin_gugu-product_gugu__js']);
  expect(toolActivationNames(row('browser_use', 'browser_use__browser_click'))).toHaveLength(1);
  expect(toolActivationNames(row('gugu', 'message_send'))).toEqual([]);
  expect(toolActivationNames(row('other', 'js'))).toEqual([]);
});
