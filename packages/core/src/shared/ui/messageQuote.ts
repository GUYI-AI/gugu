import { markdownLiteral, readMarkdownLiteral } from '../markdownLiteral';
import { conversationLink, parseConversationLink } from './guguLink';

export type MessageQuoteSource =
  | { kind: 'session'; sessionId: string; itemId: string }
  | { kind: 'chat'; chatId: string; messageId: string };

const escapePart = (value: string) => encodeURIComponent(value).replace(/[()]/g, char => `%${char.charCodeAt(0).toString(16)}`);
const escapeLabel = (value: string) => markdownLiteral(value.replace(/[\r\n]+/g, ' '));

/** A timeline item keeps its own identity; an IM message keeps its real chat/message identity. */
export function messageQuoteLink(source: MessageQuoteSource): string {
  if (source.kind === 'chat') return conversationLink(source.chatId, source.messageId);
  if (!source.sessionId || !source.itemId) throw new Error('A session quote needs its session and original item');
  return `gugu-session://${escapePart(source.sessionId)}?message=${escapePart(source.itemId)}`;
}

export function parseMessageQuoteLink(link: string): MessageQuoteSource | null {
  const chat = parseConversationLink(link);
  if (chat?.messageId) return { kind: 'chat', chatId: chat.chatId, messageId: chat.messageId };
  const match = /^gugu-session:\/\/([^/?#]+)\?message=([^&#]+)$/.exec(link);
  if (!match) return null;
  try {
    const sessionId = decodeURIComponent(match[1]!), itemId = decodeURIComponent(match[2]!);
    return sessionId && itemId ? { kind: 'session', sessionId, itemId } : null;
  } catch { return null; }
}

/** Ordinary prompt text already survives queues and native histories; no separate transient reply state. */
export function messageQuoteText(source: MessageQuoteSource, text: string, sender: string, number?: number): string {
  return `> ${number ? `${number}. ` : ''}[${escapeLabel(sender)}](${messageQuoteLink(source)})\n${text.split(/\r?\n/).map(line => `> ${line}`).join('\n')}\n\n`;
}

type Quote = { source: MessageQuoteSource; link: string; sender: string; excerpt: string };

/** Only explicitly numbered sources belong to a selection list. Never eat a blockquote from the authored body. */
function readBlock(lines: string[], start: number, expected?: number) {
  const header = /^> (?:(\d+)\. )?\[((?:\\.|[^\]\\])*)\]\(([^\s]+)\)$/.exec(lines[start] ?? '');
  if (!header) return null;
  // Page screenshots can occupy the first numbers. Further selections must still be consecutive.
  const number = header[1] ? Number(header[1]) : undefined;
  if (number !== undefined && (!Number.isSafeInteger(number) || number < 1 || String(number) !== header[1])) return null;
  if (expected !== undefined && number !== expected) return null;
  const link = header[3]!, source = parseMessageQuoteLink(link);
  if (!source) return null;
  const quoted: string[] = [];
  let index = start + 1;
  while (index < lines.length && /^>(?: |$)/.test(lines[index]!)) quoted.push(lines[index++]!.replace(/^> ?/, ''));
  if (!quoted.length || lines[index] !== '') return null;
  return { quote: { source, link, sender: readMarkdownLiteral(header[2]!), excerpt: quoted.join('\n') },
    number, next: index + 1 };
}

export function readMessageQuote(text: string): (Quote & { body: string; selections?: (Quote & { number: number })[] }) | null {
  if (!text.startsWith('> ')) return null;
  const lines = text.split(/\r?\n/);
  const first = readBlock(lines, 0);
  if (!first) return null;
  if (first.number === undefined) return { ...first.quote, body: lines.slice(first.next).join('\n') };
  const selections = [{ ...first.quote, number: first.number }];
  let index = first.next;
  for (let number = first.number + 1; ; number++) {
    const block = readBlock(lines, index, number);
    if (!block) break;
    selections.push({ ...block.quote, number });
    index = block.next;
  }
  return { ...first.quote, selections, body: lines.slice(index).join('\n') };
}
