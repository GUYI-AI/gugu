export function unwrapCodexSendOutput(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.startsWith('Wall time: ')) return raw;
  const frame = /^Wall time: \d+(?:\.\d+)? seconds\r?\nOutput:\r?\n/.exec(raw);
  if (!frame) return raw;
  try {
    const blocks: unknown = JSON.parse(raw.slice(frame[0].length));
    return Array.isArray(blocks) ? { content: blocks } : null;
  } catch { return null; }
}

/**
 * The object a tool answered: the JSON itself, or the JSON in an MCP result's text content (a harness keeps either; Codex
 * keeps the MCP result and shows a "Wall time … Output:" text beside it). An error envelope answered nothing.
 * `accepts` picks the answer among content blocks; a string that names none of `mentions` is turned away unparsed.
 */
export function toolAnswer(raw: unknown, accepts: (value: Record<string, unknown>) => boolean,
  mentions: readonly string[] = []): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    if (mentions.length && !mentions.some((word) => raw.includes(word))) return null;
    try { return toolAnswer(JSON.parse(raw), accepts, mentions); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object') return null;
  const value: Record<string, unknown> & { content?: { type?: unknown; text?: unknown }[] } = raw as Record<string, unknown>;
  if (value.isError === true || value.ok === false || value.status === 'error' || value.status === 'failed') return null;
  if (!Array.isArray(raw) && accepts(value)) return value;
  const content: { type?: unknown; text?: unknown }[] | undefined = Array.isArray(raw) ? raw : value.content;
  if (Array.isArray(content)) for (const block of content) {
    if (block?.type === 'text') { const result = toolAnswer(block.text, accepts, mentions); if (result) return result; }
  }
  return null;
}

/** A send receipt names a message or its recipients. Every done tool call is asked whether it is one, on every rebuild
 * of a transcript: the other tools' outputs are turned away unparsed. */
export function sendReceipt(raw: unknown): Record<string, unknown> | null {
  return toolAnswer(unwrapCodexSendOutput(raw), (value) => typeof value.message_id === 'string' || Array.isArray(value.recipients), ['message_id', 'recipients']);
}

/** A message attachment link carries its canonical source chat; the host still checks message access. */
export function sentAttachmentLink(messageId: string, chatId?: string): string {
  return `gugu-message-file://${messageId}${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`;
}

export function parseSentAttachmentLink(href: string): { messageId: string; chatId?: string } | null {
  const match = /^gugu-message-file:\/\/([a-f0-9-]{36})(?:\?chat=([a-f0-9-]{36}))?$/i.exec(href);
  return match ? { messageId: match[1]!.toLowerCase(), ...(match[2] ? { chatId: match[2].toLowerCase() } : {}) } : null;
}
