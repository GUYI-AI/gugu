import { describe, expect, it, vi } from 'vitest';
import { previousModelCompaction, rewriteForSwitchedModel } from './model-switch-request';

// Item shapes as Codex 0.180.0 replayed them from each engine's turns on staging (ids shortened, text replaced).
const user = { type: 'message', role: 'user', id: 'msg_01a2', content: [{ type: 'input_text', text: 'run it' }] };
const said = (id: string) => ({ type: 'message', role: 'assistant', id, status: 'completed', content: [{ type: 'output_text', text: '42' }] });
const call = (id: string) => ({ type: 'function_call', id, call_id: 'call_1', name: 'exec_command', arguments: '{}' });
const output = { type: 'function_call_output', id: 'fco_01a2', call_id: 'call_1', output: '42' };
const glm = [user, { type: 'reasoning', id: 'item_f01', summary: [] }, call('item_d31'), output, said('item_035')];
const deepSeek = [user, call('call_1'), output, said('chatcmpl-7f')];
const converted = [user, { type: 'reasoning', id: 'rs_resp_x', summary: [] },
  { type: 'reasoning', id: 'rs_resp_x_1', summary: [], encrypted_content: 'ccswitch-anthropic-thinking-v1:eyJ9' },
  call('fc_call_1'), output, said('resp_x_msg')];
const gpt = [user, { type: 'reasoning', id: 'rs_04a6', summary: [], encrypted_content: 'gAAAA' },
  { type: 'custom_tool_call', id: 'ctc_04a6', call_id: 'call_2', name: 'exec', input: 'echo' },
  { type: 'custom_tool_call_output', id: 'ctco_01a2', call_id: 'call_2', output: '42' }, said('msg_04a6')];

const bytes = (model: string, input: unknown[], store = false) => Buffer.from(JSON.stringify({ model, stream: true, store, input }, null, 1));
const sent = (raw: Buffer<ArrayBuffer>, currentModel?: string) =>
  JSON.parse(rewriteForSwitchedModel(raw, { responses: true, currentModel }).toString('utf8'));
const answered = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '42' }] };
const bare = { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: '{}' };

describe('a history replayed to an OpenAI model', () => {
  it('drops GLM ids and reasoning that carries no encrypted content, and keeps the call pairing', () => {
    expect(sent(bytes('gpt-6-luna', glm)).input).toEqual([user, bare, output, answered]);
  });
  it('drops DeepSeek ids', () => {
    expect(sent(bytes('gpt-6-luna', deepSeek)).input).toEqual([user, bare, output, answered]);
  });
  it('drops what the converter wrote: its ids, its reasoning and its stand-in encrypted content', () => {
    expect(sent(bytes('gpt-6-luna', converted)).input).toEqual([user, call('fc_call_1'), output, answered]);
  });
  it('rewrites one history the same way every time, so the upstream cache still matches', () => {
    const rewrite = () => rewriteForSwitchedModel(bytes('gpt-6-luna', glm), { responses: true });
    expect(rewrite()).toEqual(rewrite());
  });
  it('sends an OpenAI session’s own history byte for byte', () => {
    const raw = bytes('gpt-6-luna', gpt);
    expect(rewriteForSwitchedModel(raw, { responses: true })).toBe(raw);
  });
  it('leaves stored reasoning referenced by id to an upstream that stores it', () => {
    const raw = bytes('gpt-6-luna', [user, { type: 'reasoning', id: 'rs_04a6', summary: [] }], true);
    expect(rewriteForSwitchedModel(raw, { responses: true })).toBe(raw);
  });
  it('sends another model everything, its own reasoning included', () => {
    for (const [model, history] of [['glm-5.3-flash', gpt], ['glm-5.3-flash', glm], ['deepseek-v4.1-flash', deepSeek], ['gpt-oss-120b', glm]] as const) {
      const raw = bytes(model, [...history]);
      expect(rewriteForSwitchedModel(raw, { responses: true })).toBe(raw);
    }
  });
});

it('knows an OpenAI model by the name sent, and guesses at no other', () => {
  const cleaned = (model: string) => sent(bytes(model, deepSeek)).input[1].id === undefined;
  for (const name of ['gpt-6-luna', 'openai/gpt-5.5', 'o4-mini', 'codex-auto-review', 'GPT-5.6']) expect(cleaned(name), name).toBe(true);
  for (const name of ['glm-5.3', 'gpt-oss-120b', 'my-relay-model', 'claude-opus-5', 'qwen/omni']) expect(cleaned(name), name).toBe(false);
});

const turn = (fields: object) => ({ 'x-codex-turn-metadata': JSON.stringify({ thread_id: 'thread', thread_source: 'user', ...fields }) });

it('takes only the two compactions Codex runs with the previous model, on its main thread', () => {
  for (const reason of ['comp_hash_changed', 'model_downshift']) expect(previousModelCompaction(turn({ compaction: { reason } }))).toEqual({ threadId: 'thread' });
  for (const headers of [turn({ compaction: { reason: 'context_limit' } }), turn({ compaction: { reason: 'user_requested' } }),
    turn({ request_kind: 'turn' }), turn({ thread_source: 'subagent', compaction: { reason: 'comp_hash_changed' } }),
    { 'x-codex-turn-metadata': 'not json' }, {}]) expect(previousModelCompaction(headers)).toBeNull();
});

it('sends that compaction to the current model, then cleans its history for it', () => {
  const replaced = vi.fn();
  const out = rewriteForSwitchedModel(bytes('glm-5.3-flash', glm), { currentModel: 'gpt-6-luna', responses: true, onModelReplaced: replaced });
  expect(JSON.parse(out.toString('utf8'))).toMatchObject({ model: 'gpt-6-luna', input: [user, bare, output, answered] });
  expect(replaced).toHaveBeenCalledExactlyOnceWith('glm-5.3-flash', 'gpt-6-luna');
  // Already on the current model (switched and switched back): nothing to say and nothing to change.
  const raw = bytes('gpt-6-luna', gpt);
  expect(rewriteForSwitchedModel(raw, { currentModel: 'gpt-6-luna', responses: true, onModelReplaced: replaced })).toBe(raw);
  expect(replaced).toHaveBeenCalledTimes(1);
});

it('leaves that compaction with the previous model while the connection still serves it', () => {
  const raw = bytes('deepseek-v4', deepSeek), options = { currentModel: 'gpt-6-luna', responses: true };
  expect(rewriteForSwitchedModel(raw, { ...options, serves: (model) => model === 'deepseek-v4' })).toBe(raw);
  expect(JSON.parse(rewriteForSwitchedModel(raw, { ...options, serves: () => false }).toString('utf8')).model).toBe('gpt-6-luna');
});
