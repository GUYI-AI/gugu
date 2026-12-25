// Adapted from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), shared/grok-import.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304. Modified for Gugu: only a Bot's skills and connected apps are read (its
// role, memories and routines are not imported), the OpenMausBot package plan and export re-writer are removed, and
// text is scrubbed with Gugu's own secret redactor. The export's shape, the repairs for what a chat window does to it
// and its credential refusal adapt an MIT-licensed importer (Hermes agent-importers). See THIRD_PARTY_NOTICES.md.
//
// Grok Bot keeps a Bot's setup in its own cloud account and has no export button, so the Bot writes its own: the person
// sends it GROK_EXPORT_PROMPT and it saves the file into Downloads. Pure text: no file system here.
import { redactContentSecrets } from '@gugu/session-shared/logger';

export const GROK_EXPORT_FORMAT = 'grok-bot-export';
const OLD_EXPORT_FORMAT = 'openmaus.grok/1';
/** How the file the Bot writes is named, one per Bot. */
export const GROK_EXPORT_FILE = /^grok-bot-export[^/\\]*\.(?:json|md|txt)$/i;
export const GROK_EXPORT_MAX_CHARS = 4 * 1024 * 1024;
/** Failed brace matches before a reply stops being searched: each one scans to the end of the text. */
const MAX_UNBALANCED = 50;

export const GROK_EXPORT_PROMPT = `I'm moving to another assistant. Export only the skills and connected apps I own or have permission to move. Do not change, pause or delete anything.

Write one JSON document with exactly this shape, then save it as grok-bot-export-<your name>.json (your name in lowercase, spaces as hyphens) in my Downloads folder if you can write to my computer; otherwise attach it to your reply, or put the whole document in a single \`\`\`json code block.

{
  "format": "${GROK_EXPORT_FORMAT}",
  "version": 1,
  "bots": [
    {
      "name": "your name",
      "skills": [
        {"name": "skill name", "description": "when to use it",
         "instructions": "the COMPLETE skill text, every step, rule and output format, verbatim"}
      ],
      "apps": [{"name": "connected app or MCP server name", "mcp_url": "remote MCP URL if any, else empty"}]
    }
  ]
}

Rules: include every skill I authored or have permission to export, with full text, not summaries. If you cannot read a skill's text, leave it out and tell me in your reply; never guess. Never include passwords, API keys, tokens, webhook keys or cookies: leave those out entirely. Output valid JSON only (no comments). If it is too long for one file, split it into several complete documents with the same bot name.
`;

type GrokExportErrorCode = 'notExport' | 'cutOff' | 'tooLarge' | 'credentials' | 'newerVersion';

export class GrokExportError extends Error {
  readonly code: GrokExportErrorCode;
  constructor(code: GrokExportErrorCode) {
    super(code);
    this.name = 'GrokExportError';
    this.code = code;
  }
}

interface GrokSkill { name: string; description: string; instructions: string }
interface GrokApp { name: string; mcpUrl: string; headerNames: string[] }
interface GrokBot { name: string; skills: GrokSkill[]; apps: GrokApp[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const first = (...values: unknown[]) => values.map(str).find(Boolean) ?? '';
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const CREDENTIAL_KEY = /(?:^|_)(?:api_?key|apikey|token|secret|passwd|passphrase|credentials?|auth|authorization|bearer|cookies?|private_?key|access_?key|session_?(?:id|key|token))(?:_|$)|key$/i;
/** Named value slots of an app: their values are never read, so their names are listed rather than refused. */
const APP_VALUE_SLOTS = new Set(['headers', 'env', 'environment']);

/** One line of plain text: control and separator characters become spaces. */
function oneLine(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isCredentialKey(key: string): boolean {
  return /password/i.test(key) || CREDENTIAL_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_'));
}

function hasCredentialKeys(value: unknown, inApps = false): boolean {
  if (Array.isArray(value)) return value.some((item) => hasCredentialKeys(item, inApps));
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, child]) => !(inApps && APP_VALUE_SLOTS.has(key))
    && (isCredentialKey(key) || hasCredentialKeys(child, key === 'apps' || key === 'plugins')));
}

/** Commas that directly precede a } or ], outside string values: what a chat app or phone leaves behind. */
function dropTrailingCommas(text: string): string {
  let out = '', quoted = false, escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue;
    out += ch;
  }
  return out;
}

function looseJson(text: string): unknown {
  for (const attempt of [text, dropTrailingCommas(text)]) {
    try { return JSON.parse(attempt) as unknown; } catch { /* the next repair */ }
  }
  return undefined;
}

/** Every top-level {…} in a chat reply, by brace matching that respects JSON strings. */
function bracedObjects(text: string): string[] {
  const found: string[] = [];
  let unbalanced = 0;
  for (let at = text.indexOf('{'); at >= 0 && unbalanced < MAX_UNBALANCED;) {
    let depth = 0, quoted = false, end = -1;
    for (let i = at; i < text.length && end < 0; i += 1) {
      const ch = text[i];
      if (quoted) {
        if (ch === '\\') i += 1;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}' && --depth === 0) end = i;
    }
    if (end < 0) {
      unbalanced += 1;
      at = text.indexOf('{', at + 1);
    } else {
      found.push(text.slice(at, end + 1));
      at = text.indexOf('{', end + 1);
    }
  }
  return found;
}

const isExportDocument = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && (value.format === GROK_EXPORT_FORMAT || value.format === OLD_EXPORT_FORMAT || Array.isArray(value.bots));
const looksLikeBot = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && Boolean(str(value.name)) && ['instructions', 'memories', 'skills', 'routines', 'apps'].some((key) => key in value);

/** Inside a reply only export-shaped objects count. A file that is nothing but JSON may also be a bare Bot or a list of
 * Bots. Repairs run only once the text as written has found nothing. */
function documentsIn(text: string): Array<Record<string, unknown>> {
  const repaired = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  for (const version of repaired === text ? [text] : [text, repaired]) {
    const whole = looseJson(version.trim());
    if (isExportDocument(whole)) return [whole];
    if (looksLikeBot(whole)) return [{ bots: [whole] }];
    if (Array.isArray(whole) && whole.length && whole.every(looksLikeBot)) return [{ bots: whole }];
    const documents = bracedObjects(version).map(looseJson).filter(isExportDocument);
    if (documents.length) return documents;
  }
  return [];
}

function readApp(app: unknown): GrokApp[] {
  const record = isRecord(app) ? app : {};
  const name = typeof app === 'string' ? app.trim() : first(record.name, record.label, record.id, record.slug);
  return name ? [{
    name: oneLine(redactContentSecrets(name)),
    mcpUrl: first(record.mcp_url, record.mcpUrl, record.url),
    headerNames: isRecord(record.headers) ? Object.keys(record.headers).map(oneLine) : [],
  }] : [];
}

function readBot(bot: Record<string, unknown>): GrokBot {
  return {
    name: oneLine(first(bot.name)),
    skills: list(bot.skills).flatMap((skill) => isRecord(skill) ? [{
      name: oneLine(redactContentSecrets(first(skill.name, skill.title))),
      description: redactContentSecrets(first(skill.description, skill.summary)),
      instructions: redactContentSecrets(first(skill.instructions, skill.body, skill.content, skill.text)),
    }] : []).filter((skill) => skill.name && skill.instructions),
    apps: list(bot.apps ?? bot.plugins ?? bot.integrations).flatMap(readApp),
  };
}

/** One Bot per name: lists are joined dropping exact repeats, so a split or repeated export imports each thing once. */
function mergeBots(bots: readonly GrokBot[]): GrokBot[] {
  const merged = new Map<string, GrokBot>();
  const union = <T,>(mine: T[], theirs: T[]) => [...new Map([...mine, ...theirs].map((item) => [JSON.stringify(item), item])).values()];
  for (const bot of bots) {
    const key = bot.name.toLowerCase();
    const into = merged.get(key);
    merged.set(key, into ? { name: into.name, skills: union(into.skills, bot.skills), apps: union(into.apps, bot.apps) } : bot);
  }
  return [...merged.values()];
}

/** The Bots in a reply or file: a bare document, a fenced one, or several with chat text around them. A document with
 * credential-looking keys is refused whole, and secret-shaped text anywhere else is redacted. */
export function parseGrokExport(text: string): GrokBot[] {
  if (text.length > GROK_EXPORT_MAX_CHARS) throw new GrokExportError('tooLarge');
  const documents = documentsIn(text.replace(/^\uFEFF/, ''));
  if (!documents.length) throw new GrokExportError(text.split('{').length > text.split('}').length ? 'cutOff' : 'notExport');
  if (documents.some((document) => hasCredentialKeys(document))) throw new GrokExportError('credentials');
  if (documents.some((document) => typeof document.version === 'number' && document.version > 1)) throw new GrokExportError('newerVersion');
  const raw = documents.flatMap((document) => (Array.isArray(document.bots) ? document.bots.filter(isRecord) : [document]));
  const bots = mergeBots(raw.map(readBot).filter((bot) => bot.name));
  if (!bots.length) throw new GrokExportError('notExport');
  return bots;
}
