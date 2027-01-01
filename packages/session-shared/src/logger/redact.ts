/**
 * String-based redaction: scans the serialized log line for secrets and PII.
 * Applied in the file transport as a defense-in-depth backstop for variadic
 * call sites that may embed secrets in message text or raw Error strings.
 *
 * Also exports DEFAULT_REDACT_PATHS for structural (field-path) redaction
 * via pino.
 */

type RedactionReplacement = string | ((substring: string, ...args: string[]) => string);

const SECRET_KEY_NAMES =
  'authorization|api[_-]?key|token|password|passphrase|secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|(?:set-)?cookie';

/**
 * A longer name that ends in a secret word: `DB_PASSWORD`, `github_token`, `openai_api_key`.
 * Both repeats are bounded: a hyphen starts a new match, so an unbounded one reads a long hyphenated
 * line once per hyphen, and every log line passes through here.
 */
const PREFIXED_SECRET_NAMES =
  '(?:[a-z0-9]{1,32}[_-]){1,8}(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|token|password|passphrase|secret)';

/** The words that mark a name as holding a secret, in a report's text and in its object fields. */
const SECRET_WORDS =
  'token|secret|password|passwd|passphrase|pwd|authorization|cookie|credential|signature|api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?key|private[_-]?key|session[_-]?key';

/**
 * A name that ends in a secret word, in any casing: `DB_PASSWORD`, `sessionToken`, `X-Amz-Signature`.
 * The repeat is bounded: a hyphen starts a new match.
 */
const SECRET_NAMES = `[a-z0-9_-]{0,64}?(?:${SECRET_WORDS})`;

/** `_KEY` alone marks a secret only in an environment variable: `primary_key` and `cache_key` are not. */
const ENV_KEY_NAMES = '(?:[A-Z0-9]+_)+KEY';

/**
 * What may stand before a name. `\b` is not enough: inside a JSON line the text of a file arrives with
 * its line breaks written as `\n`, and there is no word boundary between that `n` and the name.
 */
const NAME_START = '(^|\\\\[nrt]|[^A-Za-z0-9_])';

/** A quote with JSON structure right after it closes a string that ends in `name=`; it does not open a value. */
const NOT_A_CLOSING_QUOTE = '(?!\\s*(?:,\\s*\\\\*["{\\[]|[}\\]]\\s*(?:[,}\\]]|$)))';

/** JSON-quoted key/value: handles both "key":"value" and escaped \"key\":\"value\" */
function jsonPattern(names: string, flags: string): [RegExp, RedactionReplacement] {
  return [
    new RegExp(`(\\\\?")(${names})(\\\\?")(\\s*:\\s*)\\\\?"[^"\\\\]*\\\\?"`, flags),
    (_match, openQuote: string, keyName: string, closeQuote: string, separator: string) =>
      `${openQuote}${keyName}${closeQuote}${separator}${openQuote}[REDACTED]${openQuote}`,
  ];
}

function assignmentPatterns(names: string, flags: string): Array<[RegExp, RedactionReplacement]> {
  return [
    jsonPattern(names, flags),
    // Quoted value, as .env and TOML files write it: key = "value"
    [
      new RegExp(`${NAME_START}(${names})(\\s*[:=]\\s*)(\\\\*["'])${NOT_A_CLOSING_QUOTE}[^\\r\\n]*?\\4`, flags),
      '$1$2$3$4[REDACTED]$4',
    ],
    // Unquoted: key=value or key: bearer value. A backslash before a quote is the quoted form inside a
    // JSON line, handled above; taking it as the value would leave the line unparsable.
    [
      new RegExp(`${NAME_START}(${names})(\\s*[:=]\\s*)(?:bearer\\s+)?(?!\\\\+["'])[^\\s,"'}]+`, flags),
      '$1$2$3[REDACTED]',
    ],
  ];
}

/** Secrets that are recognisable wherever they stand. */
const TOKEN_PATTERNS: Array<[RegExp, RedactionReplacement]> = [
  // A cookie header carries several `name=value;` pairs: the whole rest of the line.
  [/\b((?:set-)?cookie)(\s*:\s*)[^\r\n"\\]+/gi, '$1$2[REDACTED]'],
  // PEM blocks (private keys)
  [/-----BEGIN[^-\n]{1,40}-----[\s\S]+?-----END[^-\n]{1,40}-----/g, '[REDACTED_PEM_BLOCK]'],
  // Known token prefixes — order matters: vendor-specific before generic
  [/\bgh[opsu]_[A-Za-z0-9]{36,255}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_GITLAB_TOKEN]'],
  [/\bnpm_[A-Za-z0-9]{36,}\b/g, '[REDACTED_NPM_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g, '[REDACTED_STRIPE_KEY]'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_ANTHROPIC_KEY]'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_OPENAI_KEY]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g, '[REDACTED_SLACK_TOKEN]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]'],
];

const SECRET_PATTERNS: Array<[RegExp, RedactionReplacement]> = [
  ...assignmentPatterns(`${SECRET_KEY_NAMES}|${PREFIXED_SECRET_NAMES}`, 'gi'),
  ...assignmentPatterns(ENV_KEY_NAMES, 'g'),
  // A query parameter named just `key` carries a credential; `plt` is the one on a page Google addresses to one account.
  [/([?&](?:key|plt)=)[^&#\s"'\\]+/gi, '$1[REDACTED]'],
  ...TOKEN_PATTERNS,
];

/**
 * For text a person keeps, such as an imported skill: it is not a log line, so a longer name or a quoted
 * value does not mean a secret there (`DB_PASSWORD = os.environ[...]` is code to keep as written).
 */
const CONTENT_SECRET_PATTERNS: Array<[RegExp, RedactionReplacement]> = [
  jsonPattern(SECRET_KEY_NAMES, 'gi'),
  [new RegExp(`\\b(${SECRET_KEY_NAMES})(\\s*[:=]\\s*)(?:bearer\\s+)?[^\\s,"'}]+`, 'gi'), '$1$2[REDACTED]'],
  ...TOKEN_PATTERNS,
];

const PII_PATTERNS: Array<[RegExp, RedactionReplacement]> = [
  // Any scheme://user:pass@ — covers postgres, mongodb, redis, mysql, amqp, https…
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/?#@]+:[^\s@/?#]+@/gi, '$1[REDACTED_CREDENTIALS]@'],
  [/\b(git|hg|svn)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1@[REDACTED_HOST]'],
  [/\b(?:[A-F0-9]{2}:){5}[A-F0-9]{2}\b/gi, '[REDACTED_MAC]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]'],
  [/\b(?:[A-F0-9]{1,4}:){2,7}[A-F0-9]{1,4}\b/gi, '[REDACTED_IP]'],
  [/\/Users\/[^\s/"\\]+/gi, '/Users/[REDACTED_USER]'],
  [/\/home\/[^\s/"\\]+/g, '/home/[REDACTED_USER]'],
  [/[A-Z]:\\Users\\[^\s\\"]+/gi, (match) => `${match.slice(0, 9)}[REDACTED_USER]`],
];

function applyRedactions(value: string, patterns: Array<[RegExp, RedactionReplacement]>): string {
  return patterns.reduce(
    (redacted, [pattern, replacement]) => redacted.replace(pattern, replacement as string),
    value
  );
}

/**
 * For a report a person sends to be diagnosed: keys and tokens go, everything else stays as it was (addresses,
 * paths, emails and the rest of a URL). A query value ends at the next parameter.
 */
const REPORT_PATTERNS: Array<[RegExp, RedactionReplacement]> = [
  ...TOKEN_PATTERNS,
  [/\b(?:AIza|sb_secret_|sbp_|hf_|github_pat_)[A-Za-z0-9_-]{10,}/g, '[REDACTED_API_KEY]'],
  // A scheme word followed by anything but an ordinary word.
  [/\b(bearer|basic)(\s+)(?![a-z]{1,15}(?![a-z0-9._~+/=-]))[a-z0-9._~+/=-]{8,}/gi, '$1$2[REDACTED]'],
  [/\b([a-z][a-z0-9+.-]{0,32}:\/\/[^\s:/?#@"']*):[^\s@/?#"']+@/gi, '$1:[REDACTED]@'],
  [new RegExp(`([?&#](?:${SECRET_NAMES}|key|sig|plt)=)[^&#\\s"'\\\\]+`, 'gi'), '$1[REDACTED]'],
  jsonPattern(SECRET_NAMES, 'gi'),
  [
    new RegExp(`${NAME_START}(${SECRET_NAMES})(\\s*[:=]\\s*)(\\\\*["'])${NOT_A_CLOSING_QUOTE}[^\\r\\n]*?\\4`, 'gi'),
    '$1$2$3$4[REDACTED]$4',
  ],
  [
    new RegExp(`(^|\\\\[nrt]|[^A-Za-z0-9_?&#-])(${SECRET_NAMES})(\\s*[:=]\\s*)(?:(?:bearer|basic|token)\\s+)?(?!\\\\+["'])[^\\s,"'}]+`, 'gi'),
    '$1$2$3[REDACTED]',
  ],
  ...assignmentPatterns(ENV_KEY_NAMES, 'g'),
];

const SECRET_FIELD_NAME = new RegExp(SECRET_WORDS, 'i');
const ENV_KEY_FIELD_NAME = new RegExp(`^${ENV_KEY_NAMES}$`);

/** Whether an object field of this name holds a secret. */
export function isSecretName(name: string): boolean {
  return SECRET_FIELD_NAME.test(name) || ENV_KEY_FIELD_NAME.test(name);
}

export function redactReport(value: string): string {
  return applyRedactions(value, REPORT_PATTERNS);
}

export function redactSecrets(value: string): string {
  return applyRedactions(value, SECRET_PATTERNS);
}

export function redactContentSecrets(value: string): string {
  return applyRedactions(value, CONTENT_SECRET_PATTERNS);
}

export function redactPii(value: string): string {
  return applyRedactions(value, PII_PATTERNS);
}

export function redactAll(value: string): string {
  return redactPii(redactSecrets(value));
}

/**
 * Field-path list for structural (pino) redaction.
 * Redacts well-known sensitive field names from structured log objects.
 * Used as the `redact` option in createPinoLogger.
 */
export const DEFAULT_REDACT_PATHS: string[] = [
  'token',
  'password',
  'secret',
  'passphrase',
  '*.token',
  '*.password',
  '*.secret',
  '*.passphrase',
  'authorization',
  'req.headers.authorization',
  'request.headers.authorization',
  '*.authorization',
  'set-cookie',
  'headers["set-cookie"]',
  'apiKey',
  'api_key',
  '*.apiKey',
  '*.api_key',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  '*.accessToken',
  '*.access_token',
  '*.refreshToken',
  '*.refresh_token',
  'clientSecret',
  'client_secret',
  '*.clientSecret',
  '*.client_secret',
  'sessionToken',
  'session_token',
  '*.sessionToken',
  '*.session_token',
];
