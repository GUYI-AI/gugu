import { loopbackFetch } from '@gugu/core/local/loopback';
import type { ModelProtocol } from '@gugu/session-core/models/custom-model';

/** Anthropic requires a limit; the other protocols keep the connection's own. */
const MAX_ANSWER_TOKENS = 4_000;

/** A saved connection as it is asked: the forwarder's address on loopback, its local key, the protocol behind it. */
export type ConnectionTarget = { endpoint: string; apiKey: string; protocol: ModelProtocol };

type Ask = { model: string; system?: string; prompt: string };
type Request = { path: string; headers: Record<string, string>; body: unknown; text: (payload: unknown) => string };

const texts = (parts: unknown, type?: string): string =>
  (Array.isArray(parts) ? parts as Array<{ type?: string; text?: string }> : [])
    .filter((part) => !type || part.type === type)
    .map((part) => part.text ?? '')
    .join('');

function request(protocol: ModelProtocol, apiKey: string, { model, system, prompt }: Ask): Request {
  const bearer = { authorization: `Bearer ${apiKey}` };
  const messages = [{ role: 'user', content: prompt }];
  switch (protocol) {
    case 'anthropic-messages':
      return {
        path: '/v1/messages',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: MAX_ANSWER_TOKENS, ...(system ? { system } : {}), messages },
        text: (payload) => texts((payload as { content?: unknown })?.content, 'text'),
      };
    case 'openai-chat-completions':
      return {
        path: '/chat/completions',
        headers: bearer,
        body: { model, messages: system ? [{ role: 'system', content: system }, ...messages] : messages },
        text: (payload) => {
          const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
          return typeof content === 'string' ? content : texts(content);
        },
      };
    case 'openai-responses':
      return {
        path: '/responses',
        headers: bearer,
        body: { model, ...(system ? { instructions: system } : {}), input: prompt, store: false },
        text: (payload) => ((payload as { output?: Array<{ content?: unknown }> })?.output ?? [])
          .map((item) => texts(item.content, 'output_text')).join(''),
      };
    case 'gemini-generate-content':
      return {
        path: `/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`,
        headers: { 'x-goog-api-key': apiKey },
        body: {
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        },
        text: (payload) => texts((payload as { candidates?: Array<{ content?: { parts?: unknown } }> })?.candidates?.[0]?.content?.parts),
      };
  }
}

/**
 * One request to a connection, for one model, with no tools: no engine runs, so nothing can act. `text` is '' when the
 * answer carries none. The refusal's body is not read: the other end's words stay out of the log.
 */
export async function completeWithConnection(
  target: ConnectionTarget,
  ask: Ask,
  signal: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; status: number }> {
  const { path, headers, body, text } = request(target.protocol, target.apiKey, ask);
  // The address is Gugu's own forwarder on loopback; it reaches the provider through the egress.
  const response = await loopbackFetch(`${target.endpoint.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) return { ok: false, status: response.status };
  // A body that is not JSON is no answer.
  return { ok: true, text: text(await response.json().catch(() => null)).trim() };
}
