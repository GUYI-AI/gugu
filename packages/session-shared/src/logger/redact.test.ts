import { describe, expect, it } from 'vitest';
import { redactContentSecrets, redactSecrets } from './redact';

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
    `https://accounts.google.com/v3/signin/continue?plt=${VALUE}&flowName=GlifWebSignIn`,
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

describe('redactSecrets on a thrown message', () => {
  it.each([
    'request failed with Bearer Zq9x1Lm4Tr7vZq9x1Lm4',
    'refused sb_secret_Zq9x1Lm4Tr7vZq9x',
    'refused AIzaZq9x1Lm4Tr7vZq9x1Lm4',
  ])('removes the credential from %s', (line) => {
    expect(redactSecrets(line)).not.toContain('Zq9x1Lm4');
  });
});

describe('redactSecrets on a JSON line', () => {
  it.each([
    { note: 'token=', next: 'kept' },
    { note: 'password: ' },
    { list: ['DB_PASSWORD='], count: 1 },
    { nested: JSON.stringify({ note: 'secret=', next: 'kept' }) },
  ])('leaves a string ending in a name as it is: %j', (entry) => {
    const line = JSON.stringify(entry);
    expect(redactSecrets(line)).toBe(line);
  });

  it.each([
    'A=1\nNOTION_TOKEN = "Zq9x1Lm4"',
    'password="Zq9x1Lm4" next',
    'token="Zq9x1Lm4"',
  ])('still parses after removing a quoted value from %j', (output) => {
    const out = redactSecrets(JSON.stringify({ output }));
    expect(out).not.toContain('Zq9x1Lm4');
    expect((JSON.parse(out) as { output: string }).output).toContain('"[REDACTED]"');
  });

  it('still removes a quoted value that begins with a bracket', () => {
    expect(redactSecrets('password = "}Zq9x1Lm4"')).toBe('password = "[REDACTED]"');
  });
});

describe('redactSecrets on a long line', () => {
  // Unbounded repeats took seconds here: one pass of the line per hyphen.
  it.each(['a-', 'ab-cd_'])('stays fast on 64 KB of %s', (unit) => {
    const line = unit.repeat(65536 / unit.length);
    const started = performance.now();
    expect(redactSecrets(line)).toBe(line);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('redactContentSecrets', () => {
  it('keeps code that only names a secret as written', () => {
    const code = 'DB_PASSWORD = os.environ["DB_PASSWORD"]\nCACHE_KEY = "user"\nnext_page_token: str = None';
    expect(redactContentSecrets(code)).toBe(code);
  });

  it.each([`password=${VALUE}`, `{"api_key":"${VALUE}"}`, `Authorization: Bearer ${VALUE}`])('removes the value from %s', (line) => {
    expect(redactContentSecrets(line)).not.toContain(VALUE);
  });
});
