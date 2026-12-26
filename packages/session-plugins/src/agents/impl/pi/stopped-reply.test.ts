import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
// @ts-expect-error the phones' own module, plain JavaScript
import { modelHistory, STOPPED_NOTE } from '../../../../../../apps/mobile/runtime/phone-model-history.mjs';
import { DIRECT_TURN_HINT } from '../../../../../core/src/local/agent/deliveryEnvelope';
import { PI_EXTENSION_CONTENT } from './plugin-file';

/** What the file Pi gets makes of a conversation before a request. */
function told(messages: unknown[]): unknown[] {
  const handlers = new Map<string, (event: { messages: unknown[] }) => { messages: unknown[] }>();
  const context = { process: { env: {}, once: () => {} }, extension: undefined as unknown as (pi: unknown) => void };
  runInNewContext(stripTypeScriptTypes(PI_EXTENSION_CONTENT).replace(/^import .*$/gm, '').replace('export default', 'extension ='), context);
  context.extension({ on: (name: string, handler: never) => handlers.set(name, handler) });
  return JSON.parse(JSON.stringify(handlers.get('context')!({ messages }).messages));
}
const text = (text: string) => ({ type: 'text', text });
const user = (said: string) => ({ role: 'user', content: [text(said)], timestamp: 1 });
const reply = (content: unknown[], stopReason: string, errorMessage?: string) => ({ role: 'assistant', content, stopReason, timestamp: 2, ...(errorMessage ? { errorMessage } : {}) });
const call = { type: 'toolCall', id: 'c1', name: 'bash', arguments: {} };
const result = { role: 'toolResult', toolCallId: 'c1', content: [text('dusk at six')], timestamp: 2 };
const note = { role: 'user', content: [text(STOPPED_NOTE)], timestamp: 2 };

it('tells the model of a stopped reply what the phones tell it', async () => {
  const messages = [
    user('essay'), reply([call], 'toolUse'), result, reply([{ type: 'thinking', thinking: 'plan' }, text('It was dusk'), call], 'aborted'),
    user('poem'), reply([text('')], 'aborted'), user('hello'), reply([text('half')], 'error', 'Stream ended'), user('2+2?'), reply([text('4')], 'stop'), user('next'),
  ];
  const seen = told(messages);
  // The phones also say which messages the owner typed; a computer does not.
  const phones = (await modelHistory(messages) as { content: { text?: string }[] }[]).map((message) => ({ ...message, content: message.content.filter((block) => block.text !== DIRECT_TURN_HINT) }));
  expect(seen).toEqual(JSON.parse(JSON.stringify(phones)));
  expect(seen.slice(0, 7)).toEqual([messages[0], messages[1], result, reply([text('It was dusk')], 'stop'), note, user('poem'), note]);
});

it('takes a stop inside a tool, which Pi keeps as an error, for a stop too', () => {
  expect(told([user('wait'), reply([], 'error', 'This operation was aborted'), user('next')])).toEqual([user('wait'), note, user('next')]);
});
