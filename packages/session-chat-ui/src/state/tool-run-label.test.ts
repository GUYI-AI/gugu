import { expect, it } from 'vitest';
import { defaultChatTranslator, type ChatTranslator } from '../localization';
import { enUSMessages, zhCNMessages } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { toolRunLabel } from './tool-run';

const from = (messages: Record<string, string>): ChatTranslator => (key, values) =>
  (messages[key] ?? defaultChatTranslator(key, values)).replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`));

// Desktop run log, design B: compact tallies; one of a kind takes the singular word.
it.each([
  ['en', from(enUSMessages), { thinking: 1, execute: 1, mcp: 1 }, '1 thought · 1 command · 1 MCP tool'],
  ['en', from(enUSMessages), { thinking: 2, execute: 7, mcp: 4 }, '2 thoughts · 7 commands · 4 MCP tools'],
  ['zh', from(zhCNMessages), { thinking: 1, execute: 7, mcp: 4 }, '思考 1 次 · 命令 7 条 · MCP 工具 4 个'],
  ['package default', defaultChatTranslator, { read: 1, edit: 2 }, '1 file read · 2 files edited'],
] as const)('words a %s tally compactly', (_, translate, tally, label) => {
  expect(toolRunLabel(tally, translate)).toBe(label);
});
