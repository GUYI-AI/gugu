import { redactAll } from '@gugu/session-shared/logger';

const MAX_SAID_LENGTH = 280;

/**
 * The SDK's `RequestError.internalError(data, msg)` writes `Internal error: <msg>`
 * (`@agentclientprotocol/sdk` core/jsonrpc.js). The prefix is the protocol's; `<msg>` is the harness's.
 */
const JSON_RPC_INTERNAL_ERROR = /^Internal error:\s*/;
/**
 * Status line in front of an HTTP error body: codex's `unexpected status <code> <reason>: <body>` (codex-rs `error.rs`,
 * with `, url: …` and later parts dropped), or a bare `<code> {json}` as claude records `errorDetails`.
 */
const STATUS_LINE = /^(?:unexpected status (\d{3})[^:]*:\s*([\s\S]*?)(?:,\s*url:\s[\s\S]*)?|(\d{3})\s+(\{[\s\S]*\}))$/;

/** The status the failing side reported beside its words: Codex's lifted `httpStatusCode`, a record's `statusCode`. */
function dataStatus(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  const status = record.httpStatusCode ?? record.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function bodyMessage(body: string): string | undefined {
  const json = body.startsWith('{') ? parseJsonObject(body) : undefined;
  const nested = json?.error && typeof json.error === 'object' ? (json.error as Record<string, unknown>).message : undefined;
  return !json ? body
    : typeof nested === 'string' ? nested
    : typeof json.message === 'string' ? json.message
    : undefined;
}

/**
 * The sentence the failing side said, as one line for the failed-turn row (#7103). **The only reader of failure text**:
 * the live `session/prompt` rejection and a turn failure decoded from any harness's record both go through it, so the
 * row says the same kind of thing however the transcript was built.
 *
 * Takes structured `data.message` over the text; unwraps the JSON-RPC internal-error prefix, an HTTP status line and an
 * `{"error":{"message"}}` / `{"message"}` body; keeps the first line, redacted (tokens, paths, IPs), capped by code
 * point. The HTTP status, when the failing side gave one (its status line, or `httpStatusCode` / `statusCode` in `data`),
 * follows the sentence as `(HTTP 400)` unless the sentence already names it; the full body stays in the turn's detail.
 * An HTML page (nginx in front of the gateway) or a JSON body without a message says nothing. Whether the text is the
 * provider's at all is the caller's call (a dropped connection is not a sentence anyone said).
 */
export function upstreamSaid(text: string, data?: unknown): string | undefined {
  const message = data && typeof data === 'object' ? (data as Record<string, unknown>).message : undefined;
  const trimmed = (typeof message === 'string' ? message : text).trim().replace(JSON_RPC_INTERNAL_ERROR, '');
  const line = STATUS_LINE.exec(trimmed);
  const body = line ? (line[2] ?? line[4]!).trim() : trimmed;
  const status = dataStatus(data) ?? (line ? Number(line[1] ?? line[3]) : undefined);
  const said = bodyMessage(body);
  const first = said?.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
  if (!first || first.startsWith('<')) return undefined;
  const sentence = Array.from(redactAll(first)).slice(0, MAX_SAID_LENGTH).join('');
  return status === undefined || new RegExp(`\\b${status}\\b`).test(sentence) ? sentence : `${sentence} (HTTP ${status})`;
}
