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
 * R6 fold      — after the page settles: a process the page marks live is open, one it marks finished is closed, a
 *                reader's own toggle is kept across the turn's end; and no process of a turn the host has ended is
 *                still marked live. Which segment is live is the page's call (turn-fold splits a turn at questions,
 *                arrivals and sends); the ledger only knows turns. Rows that cannot fold (no steps) are not judged.
 * R7 gone      — a message the host withdraws (a send taken back, a branch rewound away) is off screen within
 *                LATE_FRAMES painted frames, unless the same words are still owed by another send.
 * R9 timely    — a handed-over user message is on screen within LATE_FRAMES painted frames.
 */

export type RuleId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R9';

export const LATE_FRAMES = 10;

export type Promised = { id: string; text: string; order: number };

export type Ledger = {
  /** User messages the host has handed over and not withdrawn, oldest first. */
  promised: readonly Promised[];
  /** Ids of promised messages that must be on screen now (the tail: older ones may be virtualised away). */
  mustShow: ReadonlySet<string>;
  /** The reader's own toggles: `[data-conversation-process]` id → open. Checked at settle points. */
  toggled?: ReadonlyMap<string, boolean>;
  /** Turns the host has ended (`<turnId>:process`): none of their process rows may still be marked live. */
  ended?: ReadonlySet<string>;
  /** Promised ids already seen on screen at least once. */
  shownOnce: ReadonlySet<string>;
  /** Painted frames each promised id has been owed so far. */
  owedFrames: ReadonlyMap<string, number>;
  /** Messages the host withdrew, with the painted frames since. */
  withdrawn?: ReadonlyMap<string, { text: string; frames: number }>;
};

/**
 * `focus`: the element worth a close-up screenshot (where misplaced words actually are). `absent`: the promised id
 * whose words are nowhere in the page — maybe lost, maybe only scrolled out of the rendered window; the driver
 * scrolls to tell (driver.ts `confirmAbsent`).
 */
export type Violation = { rule: RuleId; detail: string; evidence: string; focus?: HTMLElement; absent?: string };

/** Whether a message's words are anywhere in the page's rows, drawn or clipped. */
export function wordsInPage(host: HTMLElement, text: string): boolean {
  const k = squash(key(text));
  return [...host.querySelectorAll<HTMLElement>('[data-row-kind]')].some((row) => squash(row.textContent ?? '').includes(k));
}

const RAW = /<\/?gugu_[a-z_]+|<!\[CDATA\[/;

/** Text without whitespace: inline chips (a link's icon) change spacing, not words. */
const squash = (text: string) => text.replace(/\s+/g, '');

/** First 48 chars, whitespace collapsed: enough to find a message's words inside a card that adds UI text. */
export const key = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 48);

/** body: the message's own words (its text root), squashed; text: everything the card shows. */
type Card = { id: string; text: string; body: string; height: number; el: HTMLElement };

/**
 * A person's message as drawn: a user card, or a conversation card on the reader's right that holds none (a person's
 * message arriving mid-turn is drawn that way, with its sender's name).
 */
function cards(host: HTMLElement): Card[] {
  const right = [...host.querySelectorAll<HTMLElement>('[data-agent-conversation-message][data-side="right"]')]
    .filter((el) => !el.querySelector('[data-user-card]'));
  // An assistant reply is a bubble too (data-user-card on the left side): only the person's side is a user card.
  const userCards = [...host.querySelectorAll<HTMLElement>('[data-user-card]')]
    .filter((el) => el.closest('[data-agent-conversation-message]')?.getAttribute('data-side') !== 'left');
  return [...userCards, ...right].map((el) => ({
    id: el.getAttribute('data-user-card') ?? el.getAttribute('data-agent-conversation-message') ?? '',
    text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
    body: squash(el.querySelector('[data-conversation-text]')?.textContent ?? el.textContent ?? ''),
    height: el.getBoundingClientRect().height,
    el,
  }));
}

/**
 * Whether the words a key starts with are where a reader can see them: inside every clipping box up to the card
 * (a folded bubble keeps its text in the DOM but cuts it off at "Show all"). The card's text nodes are joined without
 * whitespace (a mention or link splits words across nodes) to find where the words start; not finding them counts as
 * not visible, so a miss is loud.
 */
function wordsVisible(card: HTMLElement, k: string): boolean {
  const nodes: { node: Text; from: number; offsets: number[] }[] = [];
  let joined = '';
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const raw = node.data;
    const offsets: number[] = [];
    for (let i = 0; i < raw.length; i += 1) if (!/\s/.test(raw[i]!)) { offsets.push(i); joined += raw[i]; }
    nodes.push({ node, from: joined.length - offsets.length, offsets });
  }
  const at = joined.indexOf(squash(k));
  if (at < 0) return false;
  const hit = nodes.find((n) => at >= n.from && at < n.from + n.offsets.length)!;
  const range = document.createRange();
  const offset = hit.offsets[at - hit.from]!;
  range.setStart(hit.node, offset);
  range.setEnd(hit.node, offset + 1);
  const r = range.getBoundingClientRect();
  if (r.height === 0) return false;
  for (let el: HTMLElement | null = hit.node.parentElement; el; el = el.parentElement) {
    if (getComputedStyle(el).overflow !== 'visible') {
      const box = el.getBoundingClientRect();
      if (r.top < box.top - 1 || r.bottom > box.bottom + 1) return false;
    }
    if (el === card) break;
  }
  return true;
}

/** The promised text a card draws: the longest one it contains ("hello" must not claim "hello again"). */
function drawnText(card: Card, promised: readonly Promised[]): string | undefined {
  let best: string | undefined;
  for (const p of promised) {
    // A whole message must be the card's whole words ("好" is not drawn by "构建好了"); a long one, their start.
    const k = key(p.text);
    const whole = k.length === p.text.replace(/\s+/g, ' ').trim().length;
    const drawn = whole ? card.body === squash(k) : card.body.startsWith(squash(k));
    if (k && drawn && (!best || k.length > best.length)) best = k;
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
  const userCards = cards(host);
  const rows = [...host.querySelectorAll<HTMLElement>('[data-row-kind][data-item-id]')];
  return [
    ...drawnTwice(rows, userCards, ledger),
    ...outOfOrder(userCards, ledger),
    ...rawProtocol(host),
    ...blankPage(rows, userCards, ledger),
    ...stillWithdrawn(userCards, ledger),
    ...missing(host, userCards, ledger),
  ];
}

/** R1: item ids, then user texts against how many times the host sent them. */
function drawnTwice(rows: HTMLElement[], userCards: Card[], ledger: Ledger): Violation[] {
  const out: Violation[] = [];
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
  return out;
}

/** R2: positions of promised texts among cards must not go backwards. */
function outOfOrder(userCards: Card[], ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  let last = -1;
  for (const card of userCards) {
    const text = drawnText(card, ledger.promised);
    const hit = text === undefined ? undefined : ledger.promised.find((p) => key(p.text) === text);
    if (!hit) continue;
    if (hit.order < last) out.push({ rule: 'R2', detail: `"${key(hit.text)}" drawn after a later message`, evidence: card.id });
    last = Math.max(last, hit.order);
  }
  return out;
}

/** R3: raw protocol text anywhere on the page. */
function rawProtocol(host: HTMLElement): Violation[] {
  const pageText = host.innerText || '';
  const raw = RAW.exec(pageText);
  if (!raw) return [];
  const at = raw.index;
  return [{ rule: 'R3', detail: `protocol text "${raw[0]}" on screen`, evidence: pageText.slice(Math.max(0, at - 40), at + 80).replace(/\s+/g, ' ') }];
}

/** R4: something with content is painted once a message has been on screen. */
function blankPage(rows: HTMLElement[], userCards: Card[], ledger: Ledger): Violation[] {
  if (![...ledger.mustShow].some((id) => ledger.shownOnce.has(id))) return [];
  const painted = rows.some((row) => row.getBoundingClientRect().height > 0 && (row.innerText || '').trim().length > 0)
    || userCards.some((card) => card.height > 0 && card.text.length > 0);
  return painted ? [] : [{ rule: 'R4', detail: `page blank while ${ledger.mustShow.size} message(s) are owed`, evidence: `${rows.length} rows, ${userCards.length} cards in DOM` }];
}

/** R7: a withdrawn message leaves the screen (the same words still owed by another send may stay). */
function stillWithdrawn(userCards: Card[], ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  for (const [id, w] of ledger.withdrawn ?? []) {
    if (w.frames <= LATE_FRAMES || ledger.promised.some((p) => key(p.text) === key(w.text))) continue;
    const drawn = userCards.filter((card) => shown(card, w.text, [...ledger.promised, { id, text: w.text, order: -1 }]));
    if (drawn.length) out.push({ rule: 'R7', detail: `withdrawn message "${key(w.text)}" (${id}) still on screen ${LATE_FRAMES} frames after it was withdrawn`, evidence: drawn.map((c) => c.id).join(', '), focus: drawn[0]!.el });
  }
  return out;
}

/** R5: a message that was on screen stays; R9: a message is on screen soon after it is handed over. */
function missing(host: HTMLElement, userCards: Card[], ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  for (const p of ledger.promised) {
    if (!ledger.mustShow.has(p.id) || !key(p.text)) continue;
    if (userCards.some((card) => shown(card, p.text, ledger.promised))) continue;
    const { holder, evidence } = whereWords(host, userCards, p.text);
    const absent = holder ? undefined : p.id;
    if (ledger.shownOnce.has(p.id)) out.push({ rule: 'R5', detail: `user message "${key(p.text)}" (${p.id}) left the screen`, evidence, focus: holder, absent });
    else if ((ledger.owedFrames.get(p.id) ?? 0) > LATE_FRAMES) out.push({ rule: 'R9', detail: `user message "${key(p.text)}" (${p.id}) not drawn ${LATE_FRAMES} frames after it was handed over`, evidence, focus: holder, absent });
  }
  return out;
}

/** Where a missing message's words are, if anywhere: another kind of row, a card that clips them, or nowhere in the page. */
function whereWords(host: HTMLElement, userCards: Card[], text: string): { holder: HTMLElement | undefined; evidence: string } {
  const holder = [...host.querySelectorAll<HTMLElement>('[data-row-kind]')].find((row) => squash(row.textContent ?? '').includes(squash(key(text))));
  const box = holder?.getBoundingClientRect();
  const inside = holder?.parentElement?.closest<HTMLElement>('[data-slot], [data-row-kind], [aria-hidden="true"]');
  const where = holder && box ? `words in a ${holder.getAttribute('data-row-kind')} row (${holder.getAttribute('data-item-id') ?? ''}) at ${Math.round(box.top)},${Math.round(box.height)}px`
    + (inside ? ` inside ${inside.getAttribute('data-slot') ?? inside.getAttribute('data-row-kind') ?? 'aria-hidden'}` : '') : 'words nowhere in the page';
  const markup = holder ? ` markup: ${holder.outerHTML.replace(/\s+/g, ' ').slice(0, 700)};` : '';
  return { holder, evidence: `${where};${markup} user cards: ${userCards.map((c) => `${c.id}:${c.text.slice(0, 30)}`).join(' | ') || 'none'}` };
}

export function settleRules(host: HTMLElement, ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  for (const row of host.querySelectorAll<HTMLElement>('[data-conversation-process]')) {
    if (!row.hasAttribute('aria-expanded')) continue;
    const id = row.getAttribute('data-conversation-process') ?? '';
    const live = row.getAttribute('data-live') === 'true';
    const got = row.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed';
    const own = ledger.toggled?.get(id);
    const want = own !== undefined ? (own ? 'open' : 'closed') : live ? 'open' : 'closed';
    const why = own !== undefined ? 'the reader set it' : live ? 'marked live' : 'marked finished';
    if (got !== want) out.push({ rule: 'R6', detail: `process ${id} is ${got}, expected ${want} (${why})`, evidence: row.outerHTML.slice(0, 200) });
    if (live && ledger.ended?.has(id.replace(/#\d+$/, ''))) {
      out.push({ rule: 'R6', detail: `process ${id} still marked live after its turn ended`, evidence: row.outerHTML.slice(0, 200) });
    }
  }
  return out;
}
