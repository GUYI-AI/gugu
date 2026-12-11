/**
 * `[NO_REPLY]` — the silence marker agents used to print to decline a delivered message.
 *
 * The platform prompt no longer teaches it (2026-11-16 rewrite): staying quiet is sending nothing, and agent text never
 * reaches a chat anyway (replies go through message_send). It is still recognised because older transcripts hold it and
 * agents may keep printing it: two surfaces draw an agent's raw words back to people — the task panel (#4552) and the
 * group's running-bar preview card (#6357) — and both hide a reply made of nothing but this marker.
 */

const NO_REPLY_MARKER = '[NO_REPLY]';

/** The marker as agents actually emit it: bare, or fenced in inline code. Longest first, so a fence is taken whole. */
const FORMS = [`\`${NO_REPLY_MARKER}\``, NO_REPLY_MARKER] as const;

/**
 * Is this the whole of what the agent said — i.e. a declined turn? It is when the text is nothing but markers and
 * whitespace (agents repeat it, `[NO_REPLY][NO_REPLY]`, or pad it); any other word makes it a reply that is drawn.
 *
 * `streaming` also accepts a trailing *prefix* of the marker. Without it the marker types itself out one chunk at a
 * time and vanishes on commit — a flash is still something the reader saw.
 *
 * Empty text is deliberately not silence; it does not contain a marker.
 */
export function isGuguSilence(text: string, opts?: { streaming?: boolean }): boolean {
  let rest = text.trimStart();
  if (!rest) return false;
  for (;;) {
    const form = FORMS.find((candidate) => rest.startsWith(candidate));
    if (!form) break;
    rest = rest.slice(form.length).trimStart();
  }
  if (!rest) return true;
  return opts?.streaming === true && FORMS.some((form) => form.startsWith(rest));
}
