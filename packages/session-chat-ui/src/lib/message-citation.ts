import { annotationTargetName, type TurnAnnotation } from '@gugu/core/shared/turnAnnotations';
import type { MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote';
import { citationAnnotations, citationComment, citationExcerpt, citationFrame, citationHeading, citationPair } from '../styles/source-preview.css';

export const CITATION_GAP = 8;
export const CITATION_PAIR_GAP = 4;
export const CITATION_INSET = 10;
export const CITATION_LINE = 18;

// Before `source`, only the already-stored file line label is usable as a location.
const LINE = '(?:第 [0-9]+(?:–[0-9]+)? 行|Line [0-9]+|Lines [0-9]+–[0-9]+)';
const legacyFileLocation = new RegExp(String.raw`^.+ \(${LINE}(?: · ${LINE})*\)$`, 'u');

export function citationTarget(annotation: TurnAnnotation): { head?: string; excerpt: string; message?: MessageQuoteSource } | null {
  const { source } = annotation;
  if (!source) return legacyFileLocation.test(annotation.target) ? { excerpt: annotation.target } : null;
  if (source.kind === 'chat' || source.kind === 'session') return { excerpt: source.excerpt, message: source };
  const name = annotationTargetName(annotation.target);
  return source.excerpt ? { head: name, excerpt: source.excerpt } : { excerpt: name };
}

type AnnotationView = {
  annotations: readonly TurnAnnotation[];
  mine: boolean;
  label: string;
  activate?: (source: MessageQuoteSource) => (() => void) | undefined;
  /** A virtualized row reserves the height that its normal message text occupies. */
  layout?: readonly { quoteHeight: number; commentHeight: number; comment?: string; size: number; line: number }[];
};

export function mountMessageAnnotations(root: HTMLElement, { annotations, mine, label, activate, layout }: AnnotationView): () => void {
  root.classList.add(citationAnnotations);
  const doc = root.ownerDocument;
  annotations.forEach((annotation, index) => {
    const pair = doc.createElement('div'), cite = citationTarget(annotation), measured = layout?.[index];
    pair.dataset.messageAnnotation = '';
    pair.className = citationPair;
    if (cite) {
      const action = cite.message && activate?.(cite.message);
      const quote = doc.createElement(action ? 'button' : 'div');
      if (action) {
        quote.setAttribute('type', 'button');
        quote.setAttribute('aria-label', label);
        quote.onclick = event => { event.stopPropagation(); action(); };
      }
      quote.className = citationFrame;
      quote.dataset.citationFrame = '';
      quote.dataset.mine = String(mine);
      if (cite.head) {
        const heading = doc.createElement('span');
        heading.className = citationHeading;
        heading.textContent = cite.head;
        quote.append(heading);
      }
      const preview = doc.createElement('span');
      preview.className = citationExcerpt;
      preview.dataset.citationExcerpt = '';
      preview.textContent = cite.excerpt;
      quote.append(preview);
      if (measured) quote.style.height = `${measured.quoteHeight}px`;
      pair.append(quote);
    }
    if (annotation.comment) {
      const comment = doc.createElement('div');
      comment.className = citationComment;
      comment.textContent = measured?.comment ?? annotation.comment;
      if (measured) Object.assign(comment.style, {
        height: `${measured.commentHeight}px`, fontSize: `${measured.size}px`, lineHeight: `${measured.line}px`, whiteSpace: 'pre',
      });
      pair.append(comment);
    }
    root.append(pair);
  });
  return () => root.replaceChildren();
}
