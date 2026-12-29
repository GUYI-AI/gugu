// Adapted from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), shared/grok-import.test.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304: the cases for what Gugu still reads (skills and apps). See THIRD_PARTY_NOTICES.md.
import { describe, expect, it } from 'vitest';
import { GROK_EXPORT_FORMAT, GROK_EXPORT_PROMPT, GrokExportError, parseGrokExport } from './grok-export';

const TOKEN = 'sk-abcdefghijklmnopqrstuvwx';
const BOT = {
  name: 'Account Health', instructions: 'Own the weekly review.', memories: ['not imported'],
  skills: [
    { name: 'Weekly account health', description: 'Score accounts each week', instructions: `1. Pull usage with ${TOKEN}.\n2. Flag churn.` },
    { name: 'Empty one', description: '', instructions: '' },
  ],
  apps: [
    { name: 'Linear', mcp_url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer real-secret-value' } },
    'Gmail',
  ],
};
const FILE = JSON.stringify({ format: GROK_EXPORT_FORMAT, version: 1, bots: [BOT] }, null, 2);
const refusal = (text: string) => {
  try { parseGrokExport(text); } catch (error) { return (error as GrokExportError).code; }
  throw new Error('not refused');
};

describe('reading what a Bot wrote', () => {
  it('reads the file, a fenced reply and chat text around it, the same', () => {
    for (const text of [FILE, `Here:\n\n\`\`\`json\n${FILE}\n\`\`\`\nDone.`, `Sure {thing}! ${FILE} ok?`, `\uFEFF${FILE}`]) {
      const [bot] = parseGrokExport(text);
      expect(bot!.name).toBe('Account Health');
      expect(bot!.skills.map((skill) => skill.name)).toEqual(['Weekly account health']);
      expect(bot!.apps).toEqual([
        { name: 'Linear', mcpUrl: 'https://mcp.linear.app/mcp', headerNames: ['Authorization'] },
        { name: 'Gmail', mcpUrl: '', headerNames: [] },
      ]);
    }
  });

  it('redacts secret-shaped text and never keeps a header value', () => {
    const [bot] = parseGrokExport(FILE);
    expect(JSON.stringify(bot)).not.toContain(TOKEN);
    expect(JSON.stringify(bot)).not.toContain('real-secret-value');
  });

  it('keeps the code in a skill that only names a secret', () => {
    const instructions = 'DB_PASSWORD = os.environ["DB_PASSWORD"]';
    const [bot] = parseGrokExport(JSON.stringify({ format: GROK_EXPORT_FORMAT, version: 1,
      bots: [{ name: 'Desk', skills: [{ name: 'Query', description: 'd', instructions }] }] }));
    expect(bot!.skills[0]!.instructions).toBe(instructions);
  });

  it('joins an export split over two blocks and keeps a repeated skill once', () => {
    const part = (skills: object[]) => JSON.stringify({ format: GROK_EXPORT_FORMAT, version: 1, bots: [{ name: 'Desk', skills }] });
    const one = { name: 'Brief', description: 'd', instructions: 'Say it.' };
    const [bot] = parseGrokExport(`${part([one])}\nmore:\n${part([one, { ...one, name: 'Other' }])}`);
    expect(bot!.skills.map((skill) => skill.name)).toEqual(['Brief', 'Other']);
  });

  it('repairs trailing commas and curly quotes', () => {
    expect(parseGrokExport(FILE.replace('"Gmail"', '"Gmail",')).length).toBe(1);
    expect(parseGrokExport(FILE.replace(/"format"/, '“format”')).length).toBe(1);
  });

  it('refuses credential keys, cut-off replies, newer versions and things that are not an export', () => {
    expect(refusal(JSON.stringify({ bots: [{ name: 'A', apps: [{ name: 'X', api_key: 'k' }] }] }))).toBe('credentials');
    expect(refusal(FILE.slice(0, FILE.length / 2))).toBe('cutOff');
    expect(refusal(JSON.stringify({ format: GROK_EXPORT_FORMAT, version: 2, bots: [BOT] }))).toBe('newerVersion');
    expect(refusal('Just a chat reply.')).toBe('notExport');
  });

  it('asks only for skills and apps', () => {
    expect(GROK_EXPORT_PROMPT).toContain('"skills"');
    expect(GROK_EXPORT_PROMPT).toContain('"apps"');
    expect(GROK_EXPORT_PROMPT).not.toContain('"memories"');
    expect(GROK_EXPORT_PROMPT).not.toContain('"routines"');
  });
});
