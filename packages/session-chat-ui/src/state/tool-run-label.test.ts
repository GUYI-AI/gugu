import { expect, it } from 'vitest';
import { defaultChatTranslator, type ChatTranslator } from '../localization';
import { enUSMessages, zhCNMessages } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { tallyToolRun, toolRunLabel } from './tool-run';
import type { ToolNode } from '../model';

const from = (messages: Record<string, string>): ChatTranslator => (key, values) =>
  (messages[key] ?? defaultChatTranslator(key, values)).replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`));

// Desktop run log, design B: compact tallies; one of a kind takes the singular word.
it.each([
  ['en', from(enUSMessages), { thinking: 1, execute: 1, mcp: 1 }, '1 thought, 1 command, 1 MCP tool'],
  ['en', from(enUSMessages), { thinking: 2, execute: 7, mcp: 4 }, '2 thoughts, 7 commands, 4 MCP tools'],
  ['zh', from(zhCNMessages), { thinking: 1, execute: 7, mcp: 4 }, '思考 1 次，命令 7 条，MCP 工具 4 个'],
  ['package default', defaultChatTranslator, { read: 1, edit: 2 }, '1 file read, 2 files edited'],
] as const)('words a %s tally compactly', (_, translate, tally, label) => {
  expect(toolRunLabel(tally, translate)).toBe(label);
});

it("counts a file a phone agent opened as a file read, and another server's tool of that name as an MCP tool", () => {
  const call = (server: string) => ({ kind: 'mcp-tool-call', id: 'f', seq: 0, toolCallId: 'f', title: 'phone_file_read', server, tool: 'phone_file_read', status: 'done' }) as ToolNode;
  expect(tallyToolRun([call('gugu')], true)).toEqual({ read: 1 });
  expect(tallyToolRun([call('other')], true)).toEqual({ mcp: 1 });
});

// The first step a person sees when an agent makes a page: said in plain words, on the phone and the desktop alike.
it.each([
  ['en', from(enUSMessages), '1 guide read'],
  ['zh', from(zhCNMessages), '查看说明 1 次'],
] as const)('words a guide Gugu gave the agent in %s, not as an MCP tool', (_, translate, label) => {
  const call = (server: string) => ({ kind: 'mcp-tool-call', id: 'g', seq: 0, toolCallId: 'g', title: 'guide_read', server, tool: 'guide_read',
    status: 'done', rawInput: '{"topic":"pages"}' }) as ToolNode;
  expect(toolRunLabel(tallyToolRun([call('gugu')], true), translate)).toBe(label);
  // An attached table worked out on a phone counts as the file it read.
  expect(tallyToolRun([{ ...call('gugu'), title: 'phone_table', tool: 'phone_table' } as ToolNode], true)).toEqual({ read: 1 });
  // Another server's tool of the same name stays an MCP tool.
  expect(tallyToolRun([call('other')], true)).toEqual({ mcp: 1 });
});
