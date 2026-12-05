/**
 * Render-verify rules: what a correct session page holds in every painted frame, whatever bug is being chased.
 * Each rule reads the DOM and the scenario's ledger (what the host has handed over so far), never a specific bug.
 *
 * R1 once      — a message is drawn once: no item id twice, no user text in more cards than the host sent it.
 * R2 order     — user messages appear in the order they were sent.
 * R3 no-raw    — no protocol text on screen (<gugu_…> envelopes, CDATA).
 * R4 not-blank — once a handed-over message has been on screen, the page never goes without a row with content.
 * "On screen" means the words lie inside the card's visible box, not only in its DOM (a folded bubble hides its end).
 * R5 kept      — a user message once on screen (and not withdrawn by the host) stays on screen in every frame.
 * R6 fold      — after the page settles: a live turn's process is open while it is the newest process on the page
 *                (a steered turn's earlier segments are finished ones), a finished one closed, a reader's own
 *                toggle kept across the turn's end. Rows that cannot fold (no steps) are not judged.
 * R9 timely    — a handed-over user message is on screen within LATE_FRAMES painted frames.
 */

export type RuleId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R9';

export const LATE_FRAMES = 10;

export type Promised = { id: string; text: string; order: number };

export type Ledger = {
  /** User messages the host has handed over and not withdrawn, oldest first. */
  promised: readonly Promised[];
  /** Ids of promised messages that must be on screen now (the tail: older ones may be virtualised away). */
  mustShow: ReadonlySet<string>;
  /** Expected fold per `[data-conversation-process]` id, checked only at settle points. `live`: open if newest. */
  fold?: ReadonlyMap<string, 'open' | 'closed' | 'live'>;
  /** Promised ids already seen on screen at least once. */
  shownOnce: ReadonlySet<string>;
  /** Painted frames each promised id has been owed so far. */
  owedFrames: ReadonlyMap<string, number>;
};

export type Violation = { rule: RuleId; detail: string; evidence: string };

const RAW = /<\/?gugu_[a-z_]+|<!\[CDATA\[/;

/** Text without whitespace: inline chips (a link's icon) change spacing, not words. */
const squash = (text: string) => text.replace(/\s+/g, '');

/** First 48 chars, whitespace collapsed: enough to find a message's words inside a card that adds UI text. */
export const key = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 48);

type Card = { id: string; text: string; height: number; el: HTMLElement };

function cards(host: HTMLElement): Card[] {
  return [...host.querySelectorAll<HTMLElement>('[data-user-card]')].map((el) => ({
    id: el.getAttribute('data-user-card') ?? '',
    text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
    height: el.getBoundingClientRect().height,
    el,
  }));
}

/**
 * Whether the words a key starts with are where a reader can see them: inside every clipping box up to the card
 * (a folded bubble keeps its text in the DOM but cuts it off at "Show all"). The words are looked up by their first
 * 12 characters in one text node, else their first word; not finding them counts as not visible, so a miss is loud.
 */
function wordsVisible(card: HTMLElement, k: string): boolean {
  // The words' start: their first 12 characters if one text node holds them, else their first word.
  const pattern = (probe: string) => new RegExp(probe.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
  const probes = [pattern(k.slice(0, 12)), pattern(k.split(' ')[0]!)];
  for (const probe of probes) {
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const raw = node.textContent ?? '';
      const found = probe.exec(raw);
      if (!found) continue;
      const range = document.createRange();
      range.setStart(node, found.index);
      range.setEnd(node, found.index + 1);
      const r = range.getBoundingClientRect();
      if (r.height === 0) return false;
      for (let el: HTMLElement | null = node.parentElement; el; el = el.parentElement) {
        if (getComputedStyle(el).overflow !== 'visible') {
          const box = el.getBoundingClientRect();
          if (r.top < box.top - 1 || r.bottom > box.bottom + 1) return false;
        }
        if (el === card) break;
      }
      return true;
    }
  }
  return false;
}

/** The promised text a card draws: the longest one it contains ("hello" must not claim "hello again"). */
function drawnText(card: Card, promised: readonly Promised[]): string | undefined {
  let best: string | undefined;
  for (const p of promised) {
    const k = key(p.text);
    if (k && squash(card.text).includes(squash(k)) && (!best || k.length > best.length)) best = k;
  }
  return best;
}

function shown(card: Card, text: string, promised: readonly Promised[]): boolean {
  return card.height > 0 && drawnText(card, promised) === key(text) && wordsVisible(card.el, key(text));
}

/** Which promised ids are on screen in this frame (the driver keeps `shownOnce` / `owedFrames` from it). */
export function onScreen(host: HTMLElement, promised: readonly Promised[]): Set<string> {
  const userCards = cards(host);
  return new Set(promised.filter((p) => key(p.text) && userCards.some((card) => shown(card, p.text, promised))).map((p) => p.id));
}

export function frameRules(host: HTMLElement, ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  const userCards = cards(host);
  const rows = [...host.querySelectorAll<HTMLElement>('[data-row-kind][data-item-id]')];

  // R1: item ids, then user texts against how many times the host sent them.
  const seen = new Map<string, number>();
  for (const row of rows) {
    const id = `${row.getAttribute('data-row-kind')}:${row.getAttribute('data-item-id')}`;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  for (const [id, n] of seen) if (n > 1) out.push({ rule: 'R1', detail: `row ${id} drawn ${n} times`, evidence: id });
  const sentTimes = new Map<string, number>();
  for (const p of ledger.promised) sentTimes.set(key(p.text), (sentTimes.get(key(p.text)) ?? 0) + 1);
  for (const [text, sent] of sentTimes) {
    if (!text) continue;
    const drawn = userCards.filter((card) => shown(card, text, ledger.promised));
    if (drawn.length > sent) {
      out.push({ rule: 'R1', detail: `user text "${text}" in ${drawn.length} cards, sent ${sent}`, evidence: drawn.map((c) => c.id).join(', ') });
    }
  }

  // R2: positions of promised texts among cards must not go backwards.
  let last = -1;
  for (const card of userCards) {
    const text = drawnText(card, ledger.promised);
    const hit = text === undefined ? undefined : ledger.promised.find((p) => key(p.text) === text);
    if (!hit) continue;
    if (hit.order < last) out.push({ rule: 'R2', detail: `"${key(hit.text)}" drawn after a later message`, evidence: card.id });
    last = Math.max(last, hit.order);
  }

  // R3: raw protocol text anywhere on the page.
  const pageText = host.innerText || '';
  const raw = RAW.exec(pageText);
  if (raw) {
    const at = raw.index;
    out.push({ rule: 'R3', detail: `protocol text "${raw[0]}" on screen`, evidence: pageText.slice(Math.max(0, at - 40), at + 80).replace(/\s+/g, ' ') });
  }

  // R4: something with content is painted once a message has been on screen.
  if ([...ledger.mustShow].some((id) => ledger.shownOnce.has(id))) {
    const painted = rows.some((row) => row.getBoundingClientRect().height > 0 && (row.innerText || '').trim().length > 0)
      || userCards.some((card) => card.height > 0 && card.text.length > 0);
    if (!painted) out.push({ rule: 'R4', detail: `page blank while ${ledger.mustShow.size} message(s) are owed`, evidence: `${rows.length} rows, ${userCards.length} cards in DOM` });
  }

  // R5: a message that was on screen stays; R9: a message is on screen soon after it is handed over.
  for (const p of ledger.promised) {
    if (!ledger.mustShow.has(p.id) || !key(p.text)) continue;
    if (userCards.some((card) => shown(card, p.text, ledger.promised))) continue;
    const evidence = userCards.map((c) => `${c.id}:${c.text.slice(0, 30)}`).join(' | ') || 'no user cards';
    if (ledger.shownOnce.has(p.id)) out.push({ rule: 'R5', detail: `user message "${key(p.text)}" (${p.id}) left the screen`, evidence });
    else if ((ledger.owedFrames.get(p.id) ?? 0) > LATE_FRAMES) out.push({ rule: 'R9', detail: `user message "${key(p.text)}" (${p.id}) not drawn ${LATE_FRAMES} frames after it was handed over`, evidence });
  }
  return out;
}

export function settleRules(host: HTMLElement, ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  const all = [...host.querySelectorAll<HTMLElement>('[data-conversation-process]')];
  for (const [id, expected] of ledger.fold ?? []) {
    const row = host.querySelector<HTMLElement>(`[data-conversation-process="${CSS.escape(id)}"]`);
    if (!row || !row.hasAttribute('aria-expanded')) continue;
    const want = expected !== 'live' ? expected : row === all.at(-1) ? 'open' : 'closed';
    const got = row.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed';
    if (got !== want) out.push({ rule: 'R6', detail: `process ${id} is ${got}, expected ${want}`, evidence: row.outerHTML.slice(0, 200) });
  }
  return out;
}
