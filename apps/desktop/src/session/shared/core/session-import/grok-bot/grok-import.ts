// Copied from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), shared/grok-import.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304. Modified for Gugu: the OpenMausBot package plan (grokMovePlan and its skill,
// routine and event-note builders) and the export re-writer (grokExportDocument) are removed, the route answer type is
// removed, a few helpers are exported, and the BOM character is
// written as an escape; the export message, reader repairs, merge and credential refusal are unchanged. See THIRD_PARTY_NOTICES.md.
//
// Moving a Grok Bot here. Grok Bot keeps a Bot's setup in its own cloud account and has no export button, so the Bot
// writes its own: the person pastes GROK_EXPORT_PROMPT into its chat and brings back what it wrote. (Gugu: what it wrote
// becomes a project per Bot; see electron/.../environment-import/grok-bot.ts.)
// Pure text: the renderer and the server both read it.
//
// The export's shape, the repairs for what a chat window does to it and its credential refusal adapt an MIT-licensed
// importer (Hermes agent-importers, MIT); see THIRD_PARTY_NOTICES.md.
import { redactSecretsInText } from "./redact";

export const GROK_EXPORT_FORMAT = "grok-bot-export";
const OLD_EXPORT_FORMAT = "openmaus.grok/1";
/** How the file the Bot writes is named, one per Bot. */
export const GROK_EXPORT_FILE = /^grok-bot-export[^/\\]*\.(?:json|md|txt)$/i;
export const GROK_EXPORT_MAX_CHARS = 4 * 1024 * 1024;
/** Failed brace matches before a reply stops being searched: each one scans to the end of the text. */
const MAX_UNBALANCED = 50;

export const GROK_EXPORT_PROMPT = `I'm moving to another assistant and need a complete, machine-readable copy of your setup. Do not change, pause or delete anything.

Write one JSON document with exactly this shape, then save it as grok-bot-export-<your name>.json (your name in lowercase, spaces as hyphens): in my Downloads folder if you can write to my computer, otherwise in your workspace, and attach it to your reply. If you cannot attach files, put the whole document in a single \`\`\`json code block instead.

{
  "format": "${GROK_EXPORT_FORMAT}",
  "version": 1,
  "bots": [
    {
      "name": "your name",
      "title": "your label/job title, or empty",
      "instructions": "your full role, job description and lasting rules, verbatim where you can",
      "memories": ["each thing you remember about the work, one string per fact"],
      "user_facts": ["each fact you know about me (name, time zone, preferences), one per string"],
      "skills": [
        {"name": "skill name", "description": "when to use it",
         "instructions": "the COMPLETE skill text, every step, rule and output format, verbatim"}
      ],
      "routines": [
        {"name": "routine name",
         "instruction": "the COMPLETE instruction the routine runs, verbatim",
         "trigger": "schedule | slack | github | linear | sentry | pagerduty | email | webhook | other",
         "schedule_cron": "5-field cron expression in the routine's time zone, e.g. 0 8 * * 1-5 (empty when not on a schedule)",
         "schedule_text": "When to run, in words, as the app shows it",
         "timezone": "IANA time zone, e.g. America/New_York",
         "paused": false,
         "skills": ["names of skills this routine uses"],
         "trigger_details": "for event triggers: channel, repository, phrase, senders, etc."}
      ],
      "apps": [{"name": "connected app or MCP server name", "mcp_url": "remote MCP URL if any, else empty"}]
    }
  ]
}

Rules: include EVERY routine you own (paused ones too) and EVERY skill enabled for you, with full text, not summaries. If you cannot read something (a routine's schedule, a skill's text), leave it out and tell me in your reply what you left out; never guess or fill it in from memory. Never include passwords, API keys, tokens, webhook keys, cookies or card numbers: leave those out entirely. Output valid JSON only (no comments).
If it is too long for one message or file, split it: send several documents, each complete and valid in this same shape with the same bot name, each holding the part the others do not. They are imported together.
`;

export type GrokImportErrorCode = "notExport" | "cutOff" | "tooLarge" | "credentials" | "newerVersion" | "unusable";

/** Why a moved Bot's chat didn't come over from the Grok Bot app on this computer: the app isn't here, no Bot or several
 * Bots there have its name, or it has no chat saved. */
export const GROK_HISTORY_REASONS = ["noApp", "noMatch", "ambiguous", "empty"] as const;
export type GrokHistoryReason = typeof GROK_HISTORY_REASONS[number];

export class GrokImportError extends Error {
  readonly code: GrokImportErrorCode;
  /** The credential-looking keys, for "credentials". */
  readonly keys: string[];
  constructor(code: GrokImportErrorCode, keys: string[] = []) {
    super(code);
    this.name = "GrokImportError";
    this.code = code;
    this.keys = keys;
  }
}

export interface GrokSkill { name: string; description: string; instructions: string }
export interface GrokRoutine {
  name: string; instruction: string; trigger: string; cron: string; when: string; timeZone: string;
  paused: boolean; skills: string[]; details: string;
}
export interface GrokApp { name: string; mcpUrl: string; transport: string; headerNames: string[] }
export interface GrokBot {
  name: string; title: string; description: string; instructions: string;
  memories: string[]; userFacts: string[]; skills: GrokSkill[]; routines: GrokRoutine[]; apps: GrokApp[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const first = (...values: unknown[]) => values.map(str).find(Boolean) ?? "";
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown) => list(value).map((item) => (isRecord(item) ? first(item.text, item.content, item.name) : str(item))).filter(Boolean);
/** One line of plain text: control and separator characters become spaces (a scan, as in bot-profile.ts). */
export function oneLine(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}
export const clip = (value: string, max: number) => (value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`);

const CREDENTIAL_KEY = /(?:^|_)(?:api_?key|apikey|token|secret|passwd|passphrase|credentials?|auth|authorization|bearer|cookies?|private_?key|access_?key|session_?(?:id|key|token))(?:_|$)|key$/i;
/** Named value slots of an app: their values are never read, so their names are listed rather than refused. */
const APP_VALUE_SLOTS = new Set(["headers", "env", "environment"]);

function isCredentialKey(key: string): boolean {
  return /password/i.test(key) || CREDENTIAL_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_"));
}

function credentialKeys(value: unknown, path = "", inApps = false): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => credentialKeys(item, `${path}[${index}]`, inApps));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = path ? `${path}.${key}` : key;
    if (inApps && APP_VALUE_SLOTS.has(key)) return [];
    return [...(isCredentialKey(key) ? [here] : []), ...credentialKeys(child, here, key === "apps" || key === "plugins")];
  });
}

/** Commas that directly precede a } or ], outside string values: what a chat app or phone leaves behind. */
function dropTrailingCommas(text: string): string {
  let out = "", quoted = false, escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "," && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue;
    out += ch;
  }
  return out;
}

function looseJson(text: string): unknown {
  for (const attempt of [text, dropTrailingCommas(text)]) {
    try {
      return JSON.parse(attempt) as unknown;
    } catch {
      // the next repair
    }
  }
  return undefined;
}

/** Every top-level {…} in a chat reply, by brace matching that respects JSON strings. */
function bracedObjects(text: string): string[] {
  const found: string[] = [];
  let unbalanced = 0;
  for (let at = text.indexOf("{"); at >= 0 && unbalanced < MAX_UNBALANCED;) {
    let depth = 0, quoted = false, end = -1;
    for (let i = at; i < text.length && end < 0; i += 1) {
      const ch = text[i];
      if (quoted) {
        if (ch === "\\") i += 1;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}" && --depth === 0) end = i;
    }
    if (end < 0) {
      unbalanced += 1;
      at = text.indexOf("{", at + 1);
    } else {
      found.push(text.slice(at, end + 1));
      at = text.indexOf("{", end + 1);
    }
  }
  return found;
}

const isExportDocument = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && (value.format === GROK_EXPORT_FORMAT || value.format === OLD_EXPORT_FORMAT || Array.isArray(value.bots));
const looksLikeBot = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && Boolean(str(value.name)) && ["instructions", "memories", "user_facts", "skills", "routines", "apps"].some((key) => key in value);

/** Inside a reply only export-shaped objects count: an example list of routines is not a Bot. A file that is nothing but
 * JSON may also be a bare Bot or a bare list of Bots. Repairs run only once the text as written has found nothing. */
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
  const name = typeof app === "string" ? app.trim() : first(record.name, record.label, record.id, record.slug);
  return name ? [{
    name: oneLine(name),
    mcpUrl: first(record.mcp_url, record.mcpUrl, record.url),
    transport: first(record.transport, record.type).toLowerCase(),
    headerNames: isRecord(record.headers) ? Object.keys(record.headers) : [],
  }] : [];
}

/** The current shape, and the fields the earlier openmaus.grok/1 prompt asked for. */
function readBot(bot: Record<string, unknown>): GrokBot {
  return {
    name: oneLine(first(bot.name)),
    title: oneLine(first(bot.title)),
    description: first(bot.description),
    instructions: first(bot.instructions, bot.soul, bot.systemPrompt),
    memories: strings(bot.memories),
    userFacts: strings(bot.user_facts ?? bot.userFacts),
    skills: list(bot.skills).flatMap((skill) => {
      if (typeof skill === "string") return [{ name: skill.trim(), description: "", instructions: "" }];
      return isRecord(skill) ? [{
        name: first(skill.name, skill.title),
        description: first(skill.description, skill.summary),
        instructions: first(skill.instructions, skill.body, skill.content, skill.text),
      }] : [];
    }),
    routines: list(bot.routines).flatMap((routine) => (isRecord(routine) ? [{
      name: first(routine.name, routine.title),
      instruction: first(routine.instruction, routine.prompt, routine.instructions, routine.task),
      trigger: first(routine.trigger).toLowerCase(),
      cron: first(routine.schedule_cron, routine.cron, routine.cronExpression),
      when: first(routine.schedule_text, routine.schedule, routine.when),
      timeZone: first(routine.timezone, routine.timeZone, routine.tz),
      paused: routine.paused === true,
      skills: strings(routine.skills),
      details: first(routine.trigger_details, routine.details),
    }] : [])),
    apps: list(bot.apps ?? bot.plugins ?? bot.integrations).flatMap(readApp),
  };
}

function redactStrings<T>(value: T): T {
  if (typeof value === "string") return redactSecretsInText(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redactStrings(item)) as T;
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redactStrings(child)])) as T;
  return value;
}

/** One Bot per name: lists are joined dropping only exact repeats (two different routines may share a name) and other
 * fields keep the last non-empty value, so a split or repeated export imports each thing once. */
export function mergeGrokBots(bots: readonly GrokBot[]): GrokBot[] {
  const merged = new Map<string, GrokBot>();
  for (const bot of bots) {
    const key = bot.name.toLowerCase();
    const into = merged.get(key);
    if (!into) {
      merged.set(key, structuredClone(bot));
      continue;
    }
    const union = <T,>(mine: T[], theirs: T[]) => [...new Map([...mine, ...theirs].map((item) => [JSON.stringify(item), item])).values()];
    merged.set(key, {
      name: into.name,
      title: bot.title || into.title,
      description: bot.description || into.description,
      instructions: bot.instructions || into.instructions,
      memories: union(into.memories, bot.memories),
      userFacts: union(into.userFacts, bot.userFacts),
      skills: union(into.skills, bot.skills),
      routines: union(into.routines, bot.routines),
      apps: union(into.apps, bot.apps),
    });
  }
  return [...merged.values()];
}

/** The Bots in a reply or file: a bare document, a fenced one, or several with chat text around them. A document with
 * credential-looking keys is refused whole, and token-shaped text anywhere else is redacted, before anything uses it. */
export function parseGrokExport(text: string): GrokBot[] {
  if (text.length > GROK_EXPORT_MAX_CHARS) throw new GrokImportError("tooLarge");
  const documents = documentsIn(text.replace(/^\uFEFF/, ""));
  if (!documents.length) throw new GrokImportError(text.split("{").length > text.split("}").length ? "cutOff" : "notExport");
  const refused = documents.flatMap((document) => credentialKeys(document));
  if (refused.length) throw new GrokImportError("credentials", refused.slice(0, 5));
  if (documents.some((document) => typeof document.version === "number" && document.version > 1)) throw new GrokImportError("newerVersion");
  const raw = documents.flatMap((document) => (Array.isArray(document.bots) ? document.bots.filter(isRecord) : [document]));
  const bots = mergeGrokBots(raw.map(readBot).filter((bot) => bot.name).map((bot) => redactStrings(bot)));
  if (!bots.length) throw new GrokImportError("notExport");
  return bots;
}

// Kept from the same file's package plan, unchanged apart from `export`: names, the server address check and the
// memory notes.
export const slug = (value: string, max: number) =>
  value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");

export function uniqueSlug(value: string, fallback: string, taken: Set<string>, max = 64): string {
  const base = slug(value, max - 3) || fallback;
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
  taken.add(candidate);
  return candidate;
}

/** FNV-1a: a short stable suffix and colour pick, not a security boundary. */
export function shortHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}

const SECRET_QUERY_PARAM = /key|token|secret|pass|auth|sig|session|credential/i;
/** A path segment this long and mixed reads as a key: such an address cannot be carried without carrying the key. */
const KEY_LIKE_SEGMENT = /^(?=.*\d)(?=.*[a-zA-Z])[A-Za-z0-9_-]{24,}$/;

/** A remote server address with any key taken out, or null when it can't be carried without one. `https` only: a Bot's
 * export has no business pointing at this computer or at a plain-text address. */
export function serverAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  for (const name of Array.from(url.searchParams.keys())) {
    if (SECRET_QUERY_PARAM.test(name)) url.searchParams.delete(name);
  }
  const text = url.toString();
  const redactedEarlier = /«redacted|%C2%ABredacted/i.test(text);
  return redactedEarlier || redactSecretsInText(text) !== text || url.pathname.split("/").some((part) => KEY_LIKE_SEGMENT.test(part)) ? null : text;
}

const sameFact = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
const dedupe = (lines: string[], seen: Set<string>) => lines.filter((line) => {
  const key = sameFact(line);
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

export function memoryNotes(bot: GrokBot): { count: number; text: string | null } {
  const seen = new Set<string>();
  const facts = dedupe(bot.memories.map((line) => line.replace(/\s*\n\s*/g, " ")), seen);
  const about = dedupe(bot.userFacts.map((line) => line.replace(/\s*\n\s*/g, " ")), seen);
  const count = facts.length + about.length;
  if (!count) return { count, text: null };
  const part = (heading: string, items: string[]) => (items.length ? `## ${heading}\n\n${items.map((item) => `- ${item}`).join("\n")}\n\n` : "");
  return { count, text: `# Notes from Grok Bot\n\n${part("What I remember", facts)}${part("About the person", about)}`.trimEnd() + "\n" };
}
