import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '@main/lib/logger';
import { draftWithConnection } from './connection-draft';

vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

let server: Server | undefined;
afterEach(() => server?.close());

async function endpoint(status: number, answer: unknown) {
  const seen: Array<{ url?: string; headers: IncomingHttpHeaders; body: unknown }> = [];
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seen.push({ url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
      response.writeHead(status, { 'content-type': 'application/json' })
        .end(typeof answer === 'string' ? answer : JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/r/c1`, seen };
}

const PROTOCOLS = [
  ['openai-chat-completions', '/r/c1/chat/completions', { choices: [{ message: { content: 'written' } }] }],
  ['openai-responses', '/r/c1/responses', { output: [{ content: [{ type: 'output_text', text: 'written' }] }] }],
  ['anthropic-messages', '/r/c1/v1/messages', { content: [{ type: 'text', text: 'written' }] }],
  ['gemini-generate-content', '/r/c1/v1beta/models/m-1:generateContent', { candidates: [{ content: { parts: [{ text: 'written' }] } }] }],
] as const;

describe('draftWithConnection', () => {
  it.each(PROTOCOLS)('asks the connection once, in %s, with no tools', async (protocol, path, answer) => {
    const { url, seen } = await endpoint(200, answer);
    const result = await draftWithConnection({
      connection: { endpoint: url, apiKey: 'session-key', protocol }, model: 'm-1', prompt: 'describe',
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ ok: true, text: 'written' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(path);
    expect(JSON.stringify(seen[0]!.headers)).toContain('session-key');
    expect(JSON.stringify(seen[0]!.body)).toContain('describe');
    expect(seen[0]!.body).not.toHaveProperty('tools');
  });

  it.each([
    ['says so when the connection refuses', 401, { error: 'SECRET key and changes' }, 'connection_failed'],
    ['takes a body that is not JSON for no answer', 200, 'SECRET not json', 'unusable'],
  ])('%s, and logs nothing it said', async (_, status, answer, type) => {
    vi.mocked(log.warn).mockClear();
    const { url } = await endpoint(status, answer);
    await expect(draftWithConnection({
      connection: { endpoint: url, apiKey: 'k', protocol: 'openai-chat-completions' }, model: 'm-1', prompt: 'describe',
      signal: new AbortController().signal,
    })).resolves.toEqual({ ok: false, error: { type } });
    expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain('SECRET');
  });
});
