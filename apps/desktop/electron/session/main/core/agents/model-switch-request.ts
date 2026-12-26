import type { IncomingHttpHeaders } from 'node:http';

// @@@model-switch - a session that changed models replays a history the new model did not write, and Codex first
// compacts that history with the model it just left, on the connection it is on now. The local relays put both right on
// the copy leaving this computer: the session's record is untouched, and one history is always rewritten the same way.

const OPENAI = /^(gpt-(?!oss)|o\d|codex-)/i;

/**
 * Whether a request goes to an OpenAI model, by the name sent. A provider prefix (`openai/…`) is skipped. A name that
 * does not say so, such as a relay's own alias, is not guessed at.
 */
const isOpenAiModel = (name: string): boolean => OPENAI.test(name.slice(name.lastIndexOf('/') + 1));

/**
 * Codex labels each request. These two reasons are the compactions it runs with the previous turn's model; its other
 * compactions and its own side models keep the name they came with, and so does a subagent, which may run a model of
 * its own. `threadId` is the Codex thread, the one key a request through the converter has for its session.
 */
export function previousModelCompaction(headers: IncomingHttpHeaders): { threadId?: string } | null {
  const label = headers['x-codex-turn-metadata'];
  if (typeof label !== 'string') return null;
  try {
    const turn = JSON.parse(label) as { thread_id?: unknown; thread_source?: unknown; compaction?: { reason?: unknown } };
    const reason = turn.compaction?.reason;
    if (turn.thread_source === 'subagent' || (reason !== 'comp_hash_changed' && reason !== 'model_downshift')) return null;
    return typeof turn.thread_id === 'string' ? { threadId: turn.thread_id } : {};
  } catch {
    return null;
  }
}

/** The id each kind of item carries when an OpenAI model wrote it; any other id is refused. */
const ID_PREFIX: Record<string, string> = { message: 'msg', function_call: 'fc', custom_tool_call: 'ctc', reasoning: 'rs' };

type Item = { type?: string; id?: unknown; encrypted_content?: unknown };

/** Null when the history is already one an OpenAI model accepts. */
function openAiInput(input: Item[], stored: boolean): Item[] | null {
  let changed = false;
  const kept = input.flatMap((item) => {
    const prefix = ID_PREFIX[item.type ?? ''];
    const foreignId = prefix !== undefined && typeof item.id === 'string' && !item.id.startsWith(prefix);
    // Reasoning is only usable with its encrypted content (or by id when the upstream stores it), and the converter
    // writes a content of its own for Claude's thinking.
    const content = item.encrypted_content;
    const foreignReasoning = item.type === 'reasoning'
      && (typeof content === 'string' && content ? content.startsWith('ccswitch-') : !stored || foreignId);
    if (foreignReasoning) { changed = true; return []; }
    if (!foreignId) return [item];
    changed = true;
    const { id: _id, ...rest } = item;
    return [rest];
  });
  return changed ? kept : null;
}

export type ModelSwitchRewrite = {
  /** The session's model now, when this request is Codex's compaction with the previous one. */
  currentModel?: string;
  /** Whether this connection still serves a model: the previous one, with the larger window, then compacts as Codex asked. */
  serves?: (model: string) => boolean;
  /** A Responses request, whose history is cleaned when it goes to an OpenAI model. */
  responses: boolean;
  onModelReplaced?: (from: string, to: string) => void;
};

/** The body to send; the very bytes that came in when nothing needs changing. */
export function rewriteForSwitchedModel(raw: Buffer<ArrayBuffer>, { currentModel, serves, responses, onModelReplaced }: ModelSwitchRewrite): Buffer<ArrayBuffer> {
  let body: { model?: unknown; input?: unknown; store?: unknown };
  try { body = JSON.parse(raw.toString('utf8')) as typeof body; } catch { return raw; }
  if (!body || typeof body.model !== 'string') return raw;
  const sent = body.model;
  const model = currentModel && !serves?.(sent) ? currentModel : sent;
  const input = responses && isOpenAiModel(model) && Array.isArray(body.input) ? openAiInput(body.input as Item[], body.store !== false) : null;
  if (model === sent && !input) return raw;
  if (model !== sent) onModelReplaced?.(sent, model);
  return Buffer.from(JSON.stringify({ ...body, model, ...(input ? { input } : {}) }));
}
