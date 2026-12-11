import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpAgentApi, AcpClientFactory, AcpProcessIo } from '@gugu/session-core/agents/plugins';
import { connectStdioAcp } from '../../helpers/acp-stdio';
import { provider } from './index';

const legacy = 'turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY in the credential store';
const wrappedLegacy = `Internal error: ${legacy}`;
const safe = { name: 'RequestError', code: -32603, message: 'gugu-models:key-missing' };
const fault = (message: string, data?: object) => ({ code: -32603, message, ...(data ? { data } : {}) });

async function failureEvents(error: ReturnType<typeof fault>, adapter: (io: AcpProcessIo, toClient: AcpClientFactory) => AcpAgentApi) {
  const stdin = new PassThrough(), stdout = new PassThrough();
  stdin.on('data', bytes => {
    const request = JSON.parse(bytes.toString());
    stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error }) + '\n');
  });
  const settled = Promise.withResolvers<NormalizedEvent[]>();
  const events: NormalizedEvent[] = [];
  const client = adapter({ stdin, stdout }, () => ({
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    sessionEvent: ({ event }) => {
      events.push(event);
      if (event.kind === 'agent_state' && event.state === 'idle') settled.resolve(events);
    },
  }));
  try {
    await client.prompt({ sessionId: 'fixture', prompt: [{ type: 'text', text: 'hello' }] });
    return (await settled.promise).flatMap(event => 'error' in event && event.error ? [event.error] : []);
  } finally {
    stdin.end();
    stdout.end();
  }
}

describe('DSH ACP prompt failures', () => {
  const dsh = provider.behavior.acp!.connect;
  it.each([
    ['wrapped DSH JSON-RPC error', fault(wrappedLegacy, { diagnostic: 'synthetic-secret' })],
    ['legacy DSH sentence', fault(legacy, { diagnostic: 'synthetic-secret' })],
    ['structured error', fault('unrelated synthetic-secret', { code: 'MISSING_CREDENTIAL', diagnostic: 'synthetic-secret' })],
    ['legacy DSH sentence in JSON-RPC details', fault('Internal error', { details: legacy, diagnostic: 'synthetic-secret' })],
  ])('strips provider details before errors reach receipts and turn logs: %s', async (_name, error) => {
    expect(await failureEvents(error, dsh)).toEqual([safe, safe]);
  });

  it.each([
    ['generic internal error', fault('Internal error')],
    ['other route', fault(wrappedLegacy.replace('deepseek-official', 'unrelated'))],
    ['other engine', fault(wrappedLegacy.replace('llm-deepseek', 'llm-unrelated'))],
    ['other wrapper', fault(wrappedLegacy.replace('Internal error:', 'External error:'))],
    ['non-internal RPC code', { ...fault(wrappedLegacy), code: -32602 }],
    ['structured other type takes priority', fault(wrappedLegacy, { code: 'RATE_LIMITED' })],
  ])('does not reclassify %s', async (_name, error) => {
    const actual = await failureEvents(error, dsh);
    expect(actual).toHaveLength(2);
    expect(actual).toEqual([expect.objectContaining(error), expect.objectContaining(error)]);
  });

  it.each(['OpenCode', 'Kilo'])('leaves a plain ACP %s -32603 untouched', async () => {
    for (const error of [fault(wrappedLegacy), fault(wrappedLegacy, { code: 'MISSING_CREDENTIAL' })]) {
      expect(await failureEvents(error, connectStdioAcp)).toEqual([expect.objectContaining(error), expect.objectContaining(error)]);
    }
  });
});
