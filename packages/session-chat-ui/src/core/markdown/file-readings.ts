/**
 * A chat file a message links, as the host read it: its name, or that it cannot be read here. The transcript lays a file
 * pill out with it, so the pill is measured at the width its name paints at (a name filled in after measuring would be
 * cut at the width the link's words left it).
 */
export type FileReading = {
  /** The file's own name; null when it could not be read. */
  readonly name: string | null;
  /** Greyed: the file cannot be opened from here (gone, or in a chat this account is not in). */
  readonly unavailable: boolean;
  /** What the pill says on hover. */
  readonly title: string;
  /** Its words when it has no name and the link had no words of its own but itself (`File unavailable`). */
  readonly fallback: string;
};

/** The readings a block's pills are laid out with, as one key (each `fileReading` read here, so a new one re-measures). */
export function fileReadingsKey(html: string, reading: ((href: string) => FileReading | undefined) | undefined): string {
  if (!reading || !html.includes('gugu-file://')) return '';
  const hrefs = new Set([...html.matchAll(/data-mention-id="(gugu-file:\/\/[^"]+)"/g)].map((match) => match[1]!));
  return [...hrefs].map((href) => {
    const read = reading(href);
    return read ? `|${read.name ?? ''}\u0000${read.unavailable}\u0000${read.title}` : '|';
  }).join('');
}

const FILE_PILL = '.gg-md-mention[data-mention-kind="file"][data-mention-id^="gugu-file://"]';

/** The chat files a block's pills link (`fileLinkChip`, `@[…](gugu-file://…)`), each once. */
export function fileLinkHrefs(root: ParentNode): string[] {
  return [...new Set([...root.querySelectorAll<HTMLElement>(FILE_PILL)].map((pill) => pill.dataset.mentionId ?? ''))].filter(Boolean);
}

/**
 * The block's html with each read file pill named as read: its name (the link's own words when it has none; the
 * reading's fallback when the link had no words), greyed and titled as read. Unread pills keep the link's words.
 */
export function withFileReadings(html: string, reading: ((href: string) => FileReading | undefined) | undefined): string {
  if (!reading || !html.includes('gugu-file://')) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  let changed = false;
  for (const pill of template.content.querySelectorAll<HTMLElement>(FILE_PILL)) {
    const href = pill.dataset.mentionId ?? '';
    const read = reading(href);
    if (!read) continue;
    const words = pill.dataset.mentionLabel && pill.dataset.mentionLabel !== href ? pill.dataset.mentionLabel : null;
    const name = read.name ?? words ?? read.fallback;
    const label = pill.querySelector<HTMLElement>('.gg-md-mention-label');
    if (label) label.textContent = name;
    pill.querySelector('.gg-md-mention-place')?.remove();
    const icon = pill.querySelector<HTMLElement>('.gg-md-mention-icon');
    if (icon) icon.dataset.iconName = name;
    pill.title = read.title || name;
    if (read.unavailable) pill.dataset.unavailable = 'true';
    changed = true;
  }
  return changed ? template.innerHTML : html;
}
