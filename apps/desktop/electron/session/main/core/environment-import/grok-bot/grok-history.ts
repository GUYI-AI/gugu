// Copied from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), server/grok-history.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304. Modified for Gugu: grokChatMessages is kept as written; importGrokHistory (OpenMausBot's store write) is removed and Message is declared here. See THIRD_PARTY_NOTICES.md.
//
import { redactSecretsInText } from "@shared/core/session-import/grok-bot/redact";

/** The fields of an OpenMausBot store message that grokChatMessages fills. */
export type Message = { id: string; kind: "text"; role: "user" | "bot"; text: string; at: number; parentId: string | null };

export const GROK_HISTORY_TITLE = "Chat from Grok Bot";

type Entry = Record<string, unknown>;
type Line = { role: Message["role"]; text: string };

const words = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const record = (value: unknown): Entry => (value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {});
const list = (value: unknown) => (Array.isArray(value) ? value.map(record) : []);
const lines = (...parts: string[]) => parts.filter(Boolean).join("\n");

function widget(message: Entry, entry: Entry): string {
  const { prompt, options } = record(message.widget);
  const choices = list(options);
  const picked = choices.find((option) => option.value === entry.respondedValue)?.label ?? entry.respondedValue;
  return lines(words(prompt), choices.length ? `Choices: ${choices.map((option) => words(option.label)).filter(Boolean).join(", ")}` : "",
    words(picked) ? `Answer: ${words(picked)}` : entry.widgetSkipped === true ? "Skipped" : "");
}

/** What the Bot sent, by the type Grok Bot gives it. A card becomes a line saying what it was. */
const BOT_SENT = new Map<string, (message: Entry, entry: Entry) => string>([
  ["text", (message) => {
    const images = list(message.images).length;
    return lines(words(message.content), images === 1 ? "Sent 1 image" : images > 1 ? `Sent ${images} images` : "");
  }],
  ["widget", widget],
  ["bot-template-share", (message) => words(message.name) && [`Shared the Bot template "${words(message.name)}"`, words(message.shareUrl)].filter(Boolean).join(": ")],
  ["connector", (message) => words(message.connector) && `Asked to connect ${words(message.connector)}`],
]);

/** Each kind of entry in a Grok Bot chat; a kind or type not here is left out. */
const ENTRY = new Map<string, (entry: Entry) => Line | null>([
  ["message", (entry) => {
    if (entry.role !== "user" && entry.role !== "assistant") return null;
    const from = words(record(entry.fromAgent).name), to = words(record(entry.toAgent).name), text = words(entry.content);
    return { role: entry.role === "user" ? "user" : "bot", text: text && (from ? `${from}:\n${text}` : to ? `To ${to}:\n${text}` : text) };
  }],
  ["send-message", (entry) => {
    const message = record(entry.message);
    const sent = BOT_SENT.get(words(message.type));
    return sent ? { role: "bot", text: sent(message, entry) } : null;
  }],
  ["event", (entry) => {
    const { type, automationName, action } = record(entry.event);
    return type === "automation-changed" && words(automationName) ? { role: "bot", text: `Routine "${words(automationName)}" ${words(action)}`.trim() } : null;
  }],
]);

/** A Grok Bot chat slice's entries, read as untrusted, as one linear conversation in Grok Bot's order and times. */
export function grokChatMessages(entries: readonly unknown[]): Message[] {
  const ordered = entries.map(record)
    .filter((entry) => Number.isSafeInteger(entry.seq) && Number.isFinite(entry.timestampMs))
    .sort((a, b) => (a.seq as number) - (b.seq as number));
  const messages: Message[] = [];
  for (const [index, entry] of ordered.entries()) {
    if (index > 0 && entry.seq === ordered[index - 1]!.seq) continue;
    const line = ENTRY.get(words(entry.kind))?.(entry);
    const text = line && redactSecretsInText(line.text);
    if (!line || !text) continue;
    messages.push({ id: `grok-${entry.seq as number}`, kind: "text", role: line.role, text, at: entry.timestampMs as number, parentId: messages.at(-1)?.id ?? null });
  }
  return messages;
}
