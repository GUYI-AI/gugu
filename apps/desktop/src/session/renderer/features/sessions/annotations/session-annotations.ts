import { action, makeAutoObservable, observable } from 'mobx';
import type { SupportedLocale } from '@gugu/session-shared/format';
import { enUSAnnotationMessages, zhCNAnnotationMessages } from '../../../localization/messages-annotations';
import { annotationConversationKey, type AnnotationConversation, type BrowserAnnotationTarget, type BrowserAnnotationQuery } from '@shared/browser-annotation';
import { ANNOTATION_EXCERPT_CHARS, annotationFitsMessage, type AnnotationSource, type TurnAnnotation } from '@gugu/core/shared/turnAnnotations';
import type { ReplySource } from '@gugu/core/shared/replyDelivery';
import type { MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote';
import { getRendererSession } from '@/lib/sessionPublication';
import { placeTarget, type FileReference, type SelectionPlace } from '@shared/extensions/file-selection';
import { placeLabel } from '@/components/preview/quote-preview-file';
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';

export type BrowserAnnotationSelection = BrowserAnnotationTarget & {
  kind: 'browser';
  browserId: string;
  pick?: BrowserAnnotationQuery;
  filePath?: string;
  annotation: string;
  /** The actual page capture, with this selection's number drawn on it. */
  screenshot: File;
};
type DiffAnnotationSelection = {
  kind: 'diff';
  path: string;
  turnId: string;
  patchIndex: number;
  rowIndex: number;
  oldLine?: number;
  newLine?: number;
  text: string;
  annotation: string;
};
/** Part of a message in the conversation: its words, and who wrote it (a chat member; null on a task's timeline). */
export type MessageAnnotationSelection = {
  kind: 'message';
  messageId: string;
  authorId: string | null;
  authorName: string;
  /** Capture-time identity. Visibility of an IM capture is checked again at the send boundary. */
  source?: MessageQuoteSource;
  audience?: ReplySource;
  text: string;
  annotation: string;
};
/** Part of a file: the file where it lives, the places picked (a pill's each), and the words when there are any. */
export type FileAnnotationSelection = {
  kind: 'file';
  file: FileReference;
  places: SelectionPlace[];
  text?: string;
  annotation: string;
};
type AnnotationSelection = BrowserAnnotationSelection | DiffAnnotationSelection | MessageAnnotationSelection | FileAnnotationSelection;
type AnnotationIdentity = { id: string; number: number };
export type SessionAnnotation = AnnotationSelection & AnnotationIdentity;

export type PageComment = BrowserAnnotationSelection & AnnotationIdentity;
type PageLocator = (item: PageComment, button: HTMLButtonElement) => Promise<boolean>;

/** One conversation's unsent feedback; independent of the tab's annotation mode. */
export class SessionAnnotations {
  items: readonly SessionAnnotation[] = [];
  private nextNumber = 1;
  private readonly pages = new Map<string, PageLocator>();
  submissionVersion = 0;
  private senders: readonly (() => void)[] = [];
  private removers: readonly ((id: string) => void)[] = [];

  constructor() {
    // @@@callbacks-by-ref - senders and removers hold the callbacks as given: a deep observable array wraps each function
    // in an autoAction, so the unbind's identity filter never matched and every bound composer stayed (Air 12-16 heap).
    makeAutoObservable<this, 'senders' | 'removers' | 'pages'>(this, { pages: observable.shallow, items: observable.ref, senders: observable.ref, removers: observable.ref }, { autoBind: true });
  }

  // Screenshot numbers are baked into the image. Only draft text quotes can move.
  get quoteOffset(): number { return this.items.reduce((last, item) => Math.max(last, item.number), 0); }

  reserveNumber(): number { return this.nextNumber++; }

  add<T extends AnnotationSelection>(selection: T, number = this.reserveNumber()): T & AnnotationIdentity {
    const item = { ...selection, id: crypto.randomUUID(), number };
    this.items = [...this.items, item];
    return item;
  }

  get nextAnnotationNumber(): number { return this.nextNumber; }

  update(id: string, annotation: string): void {
    this.items = this.items.map(item => item.id === id ? { ...item, annotation } : item);
  }

  remove(id: string): void {
    if (!this.items.some(item => item.id === id)) return;
    this.items = this.items.filter(item => item.id !== id);
    for (const remove of this.removers) remove(id);
  }

  clear(): void {
    const removed = this.items;
    this.items = [];
    for (const item of removed) for (const remove of this.removers) remove(item.id);
  }

  bindRemove(remove: (id: string) => void): () => void {
    this.removers = [...this.removers, remove];
    return action(() => { this.removers = this.removers.filter(current => current !== remove); });
  }

  /** Words changed or a comment added while Send waits is still a draft; one left with the words that went is sent. */
  submitted(snapshot: readonly SessionAnnotation[]): void {
    this.items = this.items.filter(item => !snapshot.some(sent => sent.id === item.id && sent.annotation === item.annotation));
    this.submissionVersion++;
    if (!this.items.length) this.nextNumber = 1;
  }

  /** The page may be in another document. Only a visible pane in this conversation can receive a jump. */
  bindPage(browserId: string, locate: PageLocator): () => void {
    this.pages.set(browserId, locate);
    return action(() => { if (this.pages.get(browserId) === locate) this.pages.delete(browserId); });
  }

  get hasVisiblePage(): boolean { return this.pages.size > 0; }

  locatePage(item: PageComment, button: HTMLButtonElement) {
    return this.pages.get(item.browserId)?.(item, button) ?? false;
  }

  bindSend(sender: () => void): () => void {
    this.senders = [...this.senders, sender];
    return action(() => { this.senders = this.senders.filter(current => current !== sender); });
  }

  get canSend(): boolean { return this.senders.length > 0 && this.items.length > 0; }
  send(): void { this.senders.at(-1)?.(); }
}

const drafts = new Map<string, SessionAnnotations>();
export const sessionAnnotations = {
  /**
   * A chat's draft belongs to the signed-in account (another account opening the same group sees none of it). The
   * account is read here, from the renderer's session, never passed in: a page drawn outside the app's React tree (a
   * group's side-pane browser) has no auth context, and a draft filed under no account never reached the composer.
   */
  forConversation(conversation: AnnotationConversation): SessionAnnotations {
    const identity = annotationConversationKey(conversation);
    const key = conversation.kind === 'chat' ? JSON.stringify([getRendererSession()?.user.id ?? null, identity]) : identity;
    let draft = drafts.get(key);
    if (!draft) { draft = new SessionAnnotations(); drafts.set(key, draft); }
    return draft;
  },
  forSession(sessionId: string): SessionAnnotations {
    return this.forConversation({ kind: 'session', sessionId });
  },
};

/** What a comment points at, as the composer and the sent message's card both name it. */
export function annotationPlace(item: AnnotationSelection): string {
  if (item.kind === 'file') {
    const where = item.places.map(placeLabel).filter(Boolean).join(' · ');
    return where ? `${item.file.name} (${where})` : item.file.name;
  }
  return item.kind === 'browser' ? item.filePath ?? item.url : item.kind === 'message' ? item.authorName : item.path;
}

/** The chat folder file a comment is on (a computer's path is none). */
/** The chat message a comment is on: whom a send that names no one goes to (its author). A whisper's is left out, as the
 * send leaves it out of a public message (sourceHidden; a whisper names its one recipient anyway). */
export function annotationMessageSource(item: AnnotationSelection): MessageQuoteSource | undefined {
  return item.kind === 'message' && !item.audience?.is_whisper && item.source?.kind === 'chat' ? item.source : undefined;
}

export function annotationFileItemId(item: AnnotationSelection): string | undefined {
  return item.kind === 'file' ? parseGroupFileLink(item.file.target)?.itemId : undefined;
}

type PromptKey = Extract<keyof typeof enUSAnnotationMessages, `annotations.prompt.${string}`>;
const PROMPT_KIND = { diff: 'annotations.prompt.diff', file: 'annotations.prompt.file', message: 'annotations.prompt.message' } as const;
function promptCopy(locale: SupportedLocale) {
  const messages = locale === 'zh-CN' ? zhCNAnnotationMessages : enUSAnnotationMessages;
  // Only trusted coordinates and reference numbers enter templates. Page evidence stays JSON-escaped below.
  return (key: PromptKey, values: Readonly<Record<string, number>> = {}): string =>
    messages[key].replace(/\{(\w+)\}/g, (match, name: string) => Object.hasOwn(values, name) ? String(values[name]) : match);
}

/**
 * The comments as they go with the person's words: each one's card (`target`, `comment`) and the agent's text for it.
 * Localized section names; page evidence never becomes an instruction. A comment that opens a section carries its
 * heading, so the agent's texts joined by a blank line read as one sectioned list.
 */
type AnnotationAudience = { chatId: string | null; whisperId?: string };
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The first whole graphemes of `text` within the excerpt's budget of code points (an emoji sequence is never cut). */
function excerptPrefix(text: string): string {
  let prefix = '', points = 0;
  for (const { segment } of graphemes.segment(text)) {
    points += [...segment].length;
    if (points > ANNOTATION_EXCERPT_CHARS) break;
    prefix += segment;
  }
  return prefix;
}

function sourceHidden(item: SessionAnnotation, audience?: AnnotationAudience): boolean {
  if (item.kind !== 'message' || !item.audience?.is_whisper) return false;
  if (!audience || item.source?.kind !== 'chat' || item.source.chatId !== audience.chatId || !audience.whisperId) return true;
  // A whisper's words are quoted only to someone already in that whisper.
  return ![item.audience.sender_user_id, ...item.audience.to_user_ids ?? []].includes(audience.whisperId);
}

function visibleSource(item: SessionAnnotation, text: string | undefined): AnnotationSource | undefined {
  const normalized = text?.replace(/\r\n?/g, '\n');
  const prefix = normalized ? excerptPrefix(normalized) || undefined : undefined;
  const excerpt = prefix && normalized !== prefix ? prefix + '…' : prefix;
  if (item.kind === 'message') return item.source && excerpt ? { ...item.source, excerpt } : undefined;
  return { kind: item.kind === 'browser' ? 'web' : item.kind, ...(excerpt ? { excerpt } : {}) };
}

function browserAnnotationPrompt(
  item: BrowserAnnotationSelection & AnnotationIdentity, excerpt: string | undefined, copy: ReturnType<typeof promptCopy>,
): string {
  return [
  copy(item.filePath ? 'annotations.prompt.userComment' : 'annotations.prompt.browserComment', { number: item.number }),
  copy(item.filePath ? 'annotations.prompt.html' : 'annotations.prompt.browser'),
  copy('annotations.prompt.position', { x: item.rect.x, y: item.rect.y, width: item.viewport.width, height: item.viewport.height }),
  copy('annotations.prompt.untrusted'),
  `${copy(item.filePath ? 'annotations.prompt.filePath' : 'annotations.prompt.pageUrl')} ${JSON.stringify(item.filePath ?? item.url)}`, copy('annotations.prompt.frame'), `${copy('annotations.prompt.target')} ${JSON.stringify(excerpt ?? '')}`,
  `${copy('annotations.prompt.selector')} ${JSON.stringify(item.selector ?? copy('annotations.prompt.regionTarget'))}`, `${copy('annotations.prompt.targetPath')} ${JSON.stringify(item.targetPath ?? copy('annotations.prompt.regionTarget'))}`,
  ...(!item.selector ? [copy('annotations.prompt.region', { ...item.rect, number: item.number })] : []),
  `${copy('annotations.prompt.screenshot')} ${item.screenshot.name}${copy('annotations.prompt.screenshotAttachment', { number: item.number })}`,
  copy('annotations.prompt.comment'), item.annotation,
].join('\n');
}

function promptAnnotations(items: readonly SessionAnnotation[], locale: SupportedLocale, audience?: AnnotationAudience): TurnAnnotation[] {
  const copy = promptCopy(locale);
  let previousHeading: PromptKey | undefined;
  return items.map(item => {
    const hidden = sourceHidden(item, audience);
    const heading: PromptKey = item.kind !== 'browser' || item.filePath ? 'annotations.prompt.allComments' : 'annotations.prompt.browserComments';
    const opens = previousHeading !== heading;
    previousHeading = heading;
    const row = (text: string | undefined) => promptAnnotation(item, text, hidden, opens ? heading : undefined, copy);
    return hidden ? row(undefined) : withinMessage(row, item.text);
  });
}

/**
 * A comment larger than a message on its own quotes fewer of the words it is about: the quotation is cut between
 * graphemes and marked with …; the heading, place, selector and the person's comment stay whole. A comment that still
 * does not fit is returned as it is, for the sender to refuse (annotationFitsMessage).
 */
function withinMessage(row: (text: string | undefined) => TurnAnnotation, text: string | undefined): TurnAnnotation {
  const whole = row(text);
  if (!text || annotationFitsMessage(whole)) return whole;
  const parts = Array.from(graphemes.segment(text), part => part.segment);
  const quoting = (count: number) => row(`${parts.slice(0, count).join('')}…`);
  // The longest quotation that fits: `low` always fits (or is 0), `high` never does.
  let low = 0, high = parts.length;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (annotationFitsMessage(quoting(mid))) low = mid; else high = mid;
  }
  return quoting(low);
}

function promptAnnotation(item: SessionAnnotation, text: string | undefined, hidden: boolean, heading: PromptKey | undefined,
  copy: ReturnType<typeof promptCopy>): TurnAnnotation {
  const source = hidden ? undefined : visibleSource(item, text);
  const evidence = text !== undefined && (text || item.kind !== 'file') ? [copy('annotations.prompt.sourceEvidence'), ...text.split(/\r?\n/).map(line => `> ${line}`), ''] : [];
  const target = item.kind === 'message' ? [
    `${copy('annotations.prompt.author')} ${JSON.stringify(item.authorName)}`,
    ...(hidden ? [] : [`${copy('annotations.prompt.messageId')} ${JSON.stringify(item.messageId)}`]),
  ] : item.kind === 'file' ? [
    `${copy('annotations.prompt.filePath')} ${JSON.stringify(item.file.target)}`,
    ...item.places.map(place => `${copy('annotations.prompt.place')} ${JSON.stringify(placeLabel(place) || place.at)} ${JSON.stringify(placeTarget(item.file, place))}`),
  ] : item.kind === 'diff' ? [
    `${copy('annotations.prompt.filePath')} ${JSON.stringify(item.path)}`,
    copy('annotations.prompt.patch', { patch: item.patchIndex + 1 }),
    ...(item.oldLine === undefined ? [] : [copy('annotations.prompt.oldLine', { line: item.oldLine })]),
    ...(item.newLine === undefined ? [] : [copy('annotations.prompt.newLine', { line: item.newLine })]),
  ] : [];

  const entry = item.kind === 'browser' ? browserAnnotationPrompt(item, text, copy) : [
    copy('annotations.prompt.userComment', { number: item.number }), copy(PROMPT_KIND[item.kind]),
    ...target, ...evidence, copy('annotations.prompt.comment'), item.annotation,
  ].join('\n');
  const promptText = heading ? `${copy(heading)}\n\n${entry}` : entry;
  const fileItemId = annotationFileItemId(item);
  return { number: item.number, target: annotationPlace(item), comment: item.annotation, promptText, ...(source ? { source } : {}),
    ...(fileItemId ? { fileItemId } : {}) };
}

/** One send's words and comments: the words are what the person typed, the comments travel beside them. */
export type AnnotatedSend = { text: string; annotations?: TurnAnnotation[] };
export function annotatedSend(prompt: string, items: readonly SessionAnnotation[], locale: SupportedLocale = 'en-US', audience?: AnnotationAudience): AnnotatedSend {
  return { text: prompt.trim(), ...(items.length ? { annotations: promptAnnotations(items, locale, audience) } : {}) };
}
