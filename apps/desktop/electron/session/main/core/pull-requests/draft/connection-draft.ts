import { loopbackFetch } from '@gugu/core/local/loopback';
import type { ModelProtocol } from '@gugu/session-core/models/custom-model';
import type { ResolvedCustomModel } from '@main/core/agents/custom-models';
import { log } from '@main/lib/logger';
import type { PullRequestDraftError } from '@shared/core/pull-requests/pull-request-draft';

/** Anthropic requires a limit; the other protocols keep the connection's own. */
const MAX_ANSWER_TOKENS = 4_000;

type Request = { path: string; headers: Record<string, string>; body: unknown; text: (payload: unknown) => string };

const texts = (parts: unknown, type?: string): string =>
  (Array.isArray(parts) ? parts as Array<{ type?: string; text?: string }> : [])
    .filter((part) => !type || part.type === type)
    .map((part) => part.text ?? '')
    .join('');

function request(protocol: ModelProtocol, model: string, apiKey: string, prompt: string): Request {
  const bearer = { authorization: `Bearer ${apiKey}` };
  const messages = [{ role: 'user', content: prompt }];
  switch (protocol) {
    case 'anthropic-messages':
      return {
        path: '/v1/messages',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: MAX_ANSWER_TOKENS, messages },
        text: (payload) => texts((payload as { content?: unknown })?.content, 'text'),
      };
    case 'openai-chat-completions':
      return {
        path: '/chat/completions',
        headers: bearer,
        body: { model, messages },
        text: (payload) => {
          const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
          return typeof content === 'string' ? content : texts(content);
        },
      };
    case 'openai-responses':
      return {
        path: '/responses',
        headers: bearer,
        body: { model, input: prompt, store: false },
        text: (payload) => ((payload as { output?: Array<{ content?: unknown }> })?.output ?? [])
          .map((item) => texts(item.content, 'output_text')).join(''),
      };
    case 'gemini-generate-content':
      return {
        path: `/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`,
        headers: { 'x-goog-api-key': apiKey },
        body: { contents: [{ role: 'user', parts: [{ text: prompt }] }] },
        text: (payload) => texts((payload as { candidates?: Array<{ content?: { parts?: unknown } }> })?.candidates?.[0]?.content?.parts),
      };
  }
}

export type ConnectionDraftAnswer = { ok: true; text: string } | { ok: false; error: PullRequestDraftError };

/**
 * A session on the person's own API connection: one request to that connection, for that model. No harness runs, so
 * nothing can act, and the changes go nowhere but where the session's chat already goes.
 */
export async function draftWithConnection(input: {
  connection: Pick<ResolvedCustomModel, 'endpoint' | 'apiKey' | 'protocol'>;
  model: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<ConnectionDraftAnswer> {
  const { connection, model, signal } = input;
  const { path, headers, body, text } = request(connection.protocol, model, connection.apiKey, input.prompt);
  // The address is Gugu's own forwarder on loopback; it reaches the provider through the egress.
  const response = await loopbackFetch(`${connection.endpoint.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    // The status only: the log does not keep what the other end says.
    log.warn('pr draft: the connection refused the request', { protocol: connection.protocol, model, status: response.status });
    return { ok: false, error: { type: 'connection_failed' } };
  }
  // A body that is not JSON is no answer.
  const answer = text(await response.json().catch(() => null)).trim();
  return answer ? { ok: true, text: answer } : { ok: false, error: { type: 'unusable' } };
}
