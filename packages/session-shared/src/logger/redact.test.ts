import { describe, expect, it } from 'vitest';
import { redactSecrets } from './redact';

const VALUE = 'Zq9x1Lm4Tr7v';

describe('redactSecrets', () => {
  it.each([
    `OPENAI_API_KEY=${VALUE}`,
    `DB_PASSWORD=${VALUE}`,
    `NOTION_TOKEN: ${VALUE}`,
    `AWS_SECRET_ACCESS_KEY=${VALUE}`,
    `export DB_PASSWORD="${VALUE}"`,
    `NOTION_TOKEN = '${VALUE}'`,
    `api_key = "${VALUE}"`,
    `github_token=${VALUE}`,
    `{"NOTION_TOKEN":"${VALUE}"}`,
    `{"DEPLOY_KEY": "${VALUE}"}`,
    // A file's text inside one JSON line: the line break before the name is the two characters \n.
    JSON.stringify({ output: `A=1\nDB_PASSWORD=${VALUE}` }),
    JSON.stringify({ output: `A=1\nNOTION_TOKEN = "${VALUE}"` }),
    JSON.stringify({ output: `A=1\ntoken=${VALUE}` }),
    `https://example.test/mcp?key=${VALUE}`,
    `https://example.test/mcp?v=1&token=${VALUE}`,
  ])('removes the value from %s', (line) => {
    const out = redactSecrets(line);
    expect(out).toContain('[REDACTED]');
    expect(out).not.toContain(VALUE);
  });

  it('keeps the rest of the line', () => {
    expect(redactSecrets(`DB_PASSWORD="${VALUE}" HOST=db`)).toBe('DB_PASSWORD="[REDACTED]" HOST=db');
    expect(redactSecrets(`GET /mcp?key=${VALUE}&page=2`)).toBe('GET /mcp?key=[REDACTED]&page=2');
    expect(redactSecrets(`{"NOTION_TOKEN":"${VALUE}","ok":1}`)).toBe('{"NOTION_TOKEN":"[REDACTED]","ok":1}');
  });

  it.each([
    'primary_key=id cache_key: user-7',
    '{"conversation_key":"abc","sort_key":"name"}',
    'input_tokens: 512, output_tokens=64',
    'press any key: Enter',
  ])('leaves %s as it is', (line) => {
    expect(redactSecrets(line)).toBe(line);
  });
});
