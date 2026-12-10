/**
 * E — evidence: what the raw record says a person sent, read without the product's readers (a reader that misreads a
 * line would agree with itself). Facts only: who said what, on which line, whether a rewind left that line behind. No
 * segmenting, folding or merging. One small reader per harness.
 */
export type SaidFact = {
  /** A delivery: its source message id. Typed words: `typed:<line>`; matched by their words. */
  id: string;
  /** Whitespace-free words, first 24 chars. */
  words: string;
  line: number;
  /** The record's own id for the line (Claude `uuid`), when it has one. */
  uuid?: string;
  /** Off the record's final branch: a rewind left it behind. */
  rewound: boolean;
};

export const squash = (text: string) => text.replace(/\s+/g, '');
const ENVELOPE = /<gugu_delivery\b[^>]*>[\s\S]*?<\/gugu_delivery>/g;
/** Blocks a harness or Gugu wraps around input; what is left is what a person typed. */
const WRAPPED = /<([a-z_][a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1>/gi;
const NOT_TYPED = /^(?:<command-|<local-command|\(The conversation was stepped back|\[Request interrupted)/;

/** The facts in one input's text: each person's delivery, then the words typed around them. */
function inputFacts(text: string, line: number, uuid: string | undefined, rewound: boolean): SaidFact[] {
  const out: SaidFact[] = [];
  for (const envelope of text.match(ENVELOPE) ?? []) {
    // Only a person's delivery is their own message; an agent's, or one only the host's roster could tell, is not.
    if (!/from_type="human"/.test(envelope)) continue;
    const id = /\bmsg="msg:([^"]+)"/.exec(envelope)?.[1];
    const words = squash(/<!\[CDATA\[([\s\S]*?)\]\]>/.exec(envelope)?.[1] ?? '').slice(0, 24);
    if (id && words) out.push({ id, words, line, uuid, rewound });
  }
  const typed = text.replace(WRAPPED, ' ').trim();
  if (typed && !NOT_TYPED.test(text.trim()) && !/^<[a-z_]/i.test(typed)) {
    out.push({ id: `typed:${line}`, words: squash(typed).slice(0, 24), line, uuid, rewound });
  }
  return out;
}

const textOf = (content: unknown): string | null => typeof content === 'string' ? content
  : Array.isArray(content) && content.every((part) => typeof part === 'object' && part && (part as { type?: string }).type === 'text')
    ? content.map((part) => (part as { text: string }).text).join('\n') : null;

type ClaudeLine = { type?: string; uuid?: string; parentUuid?: string | null; message?: { content?: unknown };
  attachment?: { type?: string; prompt?: unknown } };

/** Claude: a user line with text (not a tool result), or input it took in mid-turn (a queued_command attachment). */
export function claudeEvidence(lines: readonly string[]): SaidFact[] {
  const rows = lines.map((line) => JSON.parse(line) as ClaudeLine);
  const byId = new Map(rows.map((row) => [row.uuid, row]));
  const branch = new Set<string | undefined>();
  // From the newest line on the tree (bookkeeping lines like queue-operation have no uuid) up its parents. A parent the
  // file does not hold proves nothing about the lines before it: they count as on the branch.
  let at = rows.findLast((row) => row.uuid);
  while (at) {
    branch.add(at.uuid);
    const parent = at.parentUuid ? byId.get(at.parentUuid) : undefined;
    if (at.parentUuid && !parent) { for (const row of rows.slice(0, rows.indexOf(at))) branch.add(row.uuid); break; }
    at = parent;
  }
  return rows.flatMap((row, line) => {
    const text = row.type === 'user' ? textOf(row.message?.content)
      : row.type === 'attachment' && row.attachment?.type === 'queued_command' ? textOf(row.attachment.prompt) : null;
    return text ? inputFacts(text, line, row.uuid, !branch.has(row.uuid)) : [];
  });
}

/** Codex: a user message item. Rollbacks drop whole turns; this reader keeps them (rewound: false) and says so. */
export function codexEvidence(lines: readonly string[]): SaidFact[] {
  return lines.flatMap((raw, line) => {
    const row = JSON.parse(raw) as { type?: string; payload?: { type?: string; role?: string; content?: { type?: string; text?: string }[] } };
    if (row.type !== 'response_item' || row.payload?.type !== 'message' || row.payload.role !== 'user') return [];
    const text = (row.payload.content ?? []).filter((part) => part.type === 'input_text').map((part) => part.text ?? '').join('\n');
    return inputFacts(text, line, undefined, false);
  });
}
