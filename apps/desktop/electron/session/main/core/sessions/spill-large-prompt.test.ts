import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderFirstTurn, type FirstTurnRender } from '@gugu/core/local/agent/firstTurnRender';
import { spillLargePrompt } from './spill-large-prompt';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spill-'));
  vi.stubEnv('TMPDIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const fileIn = (prompt: string) => /Read the file at (\S+) and/.exec(prompt)?.[1] ?? '';

it('counts bytes: 5,500 Chinese characters go to a file, 5,400 stay on the command line', async () => {
  const short = '字'.repeat(5_400), long = '字'.repeat(5_500);
  expect((await spillLargePrompt(short)).prompt).toBe(short);
  expect(readdirSync(dir)).toEqual([]);
  const spilled = await spillLargePrompt(long);
  expect(spilled.prompt).not.toContain('字');
  expect(readFileSync(fileIn(spilled.prompt), 'utf8')).toBe(long);
  await spilled.cleanup();
  expect(readdirSync(dir)).toEqual([]);
});

it('keeps the envelope of a message from a chat and moves only its words to the file', async () => {
  const messageId = '8c2a1660-abda-46f8-8c15-000000000002';
  const render: FirstTurnRender = {
    kind: 'envelope',
    envelope: { guguUserId: 'agent', chatId: '8c2a1660-abda-46f8-8c15-000000000001', messageId, senderUserId: 'person', replyTo: null },
    identities: new Map(),
    chat: { publicId: null, name: null, kind: 'dm' },
    timestamp: '2026-12-25 21:00',
  };
  const wrap = vi.fn((text: string) => renderFirstTurn(text, render).text);
  const words = '字'.repeat(5_400);
  // The words alone fit; wrapped in the envelope they no longer do.
  const spilled = await spillLargePrompt(words, wrap);
  const file = fileIn(spilled.prompt);
  expect(readFileSync(file, 'utf8')).toBe(words);
  expect(spilled.prompt).toBe(wrap(wrap.mock.calls[1]![0]));
  expect(spilled.prompt).toContain(messageId);
  expect(spilled.prompt).not.toContain('字');
  expect((await spillLargePrompt('short', wrap)).prompt).toBe(wrap('short'));
});

it('moves a message the command line cannot carry to the file, with its envelope if that cannot be carried either', async () => {
  const oneLine = (text: string) => !text.includes('\n');
  const inside = await spillLargePrompt('two\nlines', (text) => `[${text}]`, oneLine);
  expect(inside.prompt).toMatch(/^\[.*Read the file at .*\]$/);
  expect(readFileSync(fileIn(inside.prompt), 'utf8')).toBe('two\nlines');

  const whole = await spillLargePrompt('hello', (text) => `<from>\n${text}\n</from>`, oneLine);
  expect(oneLine(whole.prompt)).toBe(true);
  expect(readFileSync(fileIn(whole.prompt), 'utf8')).toBe('<from>\nhello\n</from>');

  expect((await spillLargePrompt('one line', undefined, oneLine)).prompt).toBe('one line');
});

it('fails when the file cannot be written instead of passing the message on the command line', async () => {
  vi.stubEnv('TMPDIR', join(dir, 'missing'));
  await expect(spillLargePrompt('字'.repeat(5_500))).rejects.toThrow('ENOENT');
  expect(existsSync(join(dir, 'missing'))).toBe(false);
});
