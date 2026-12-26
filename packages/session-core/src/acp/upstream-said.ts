import { redactAll } from '@gugu/session-shared/logger';

const MAX_SAID_LENGTH = 280;

/**
 * The SDK's `RequestError.internalError(data, msg)` writes `Internal error: <msg>`
 * (`@agentclientprotocol/sdk` core/jsonrpc.js). The prefix is the protocol's; `<msg>` is the harness's.
 */
const JSON_RPC_INTERNAL_ERROR = /^Internal error:\s*/;
/**
 * Status line in front of an HTTP error body: codex's `unexpected status <code> <reason>: <body>` (codex-rs `error.rs`,
 * with `, url: …` and later parts dropped), Claude's `<code> {json}` or Pi's `<code>: {json}`.
 */
const STATUS_LINE = /^(?:unexpected status (\d{3})[^:]*:\s*([\s\S]*?)(?:,\s*url:\s[\s\S]*)?|(\d{3}):?\s+(\{[\s\S]*\}))$/;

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
 * Summarize live and recorded failures identically (#7103). Prefer structured data.message, unwrap JSON-RPC and HTTP
 * framing, then redact and cap the first nonempty line. Append a reported HTTP status only if absent from the line.
 * HTML and JSON without a message contribute no sentence. The caller decides whether the provider authored the error.
 */
export function upstreamSaid(text: string, data?: unknown): string | undefined {
  const message = data && typeof data === 'object' ? (data as Record<string, unknown>).message : undefined;
  const trimmed = (typeof message === 'string' ? message : text).trim().replace(JSON_RPC_INTERNAL_ERROR, '');
  const line = STATUS_LINE.exec(trimmed);
  const body = (line?.at(2) ?? line?.at(4) ?? trimmed).trim();
  const status = dataStatus(data) ?? (line ? Number(line.at(1) ?? line.at(3)) : undefined);
  const said = bodyMessage(body);
  const first = said?.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
  if (!first || first.startsWith('<')) return undefined;
  const sentence = Array.from(redactAll(first)).slice(0, MAX_SAID_LENGTH).join('');
  return status === undefined || new RegExp(`\\b${status}\\b`).test(sentence) ? sentence : `${sentence} (HTTP ${status})`;
}

/**
 * Whether these are the words Pi has for a reply that stopped early: pi-ai's own for a stream closed too soon, one wording per
 * provider API (`Stream ended without finish_reason`), and Node's `terminated` for a connection that dropped while the reply was
 * coming in, alone or with the cause and its code behind it (`terminated: other side closed (UND_ERR_SOCKET)`, pi-ai `withCauseDetail`). Pi's bridge rejects the prompt with the words Pi records, so the live turn and the saved one are read by this one rule.
 */
export function isReplyCut(words: string | undefined): boolean {
  return /^(?:terminated(?:: .*\b(?:UND_ERR_[A-Z_]+|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|ENOTCONN|ENETDOWN|ENETUNREACH|EHOSTUNREACH)\)?)?$|[\w .-]*\b[Ss]tream (?:ended|closed) (?:before|without) )/.test(words ?? '');
}
