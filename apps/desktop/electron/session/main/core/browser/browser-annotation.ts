import { type AnnotationConversation, type BrowserAnnotationQuery, type BrowserAnnotationInspection } from '@shared/browser-annotation';
import { browserWebContentsRegistry } from './browser-webcontents-registry';

export async function inspectBrowserAnnotation(args: { browserId: string; conversation: AnnotationConversation; query: BrowserAnnotationQuery; capture: boolean }): Promise<BrowserAnnotationInspection> {
  const page = browserWebContentsRegistry.browserForConversation(args.browserId, args.conversation);
  if (!page) throw new Error('This conversation has no selected browser page');
  const result = await page.control({ action: 'annotate', query: args.query, capture: args.capture });
  if (!result || page.isDestroyed()) throw new Error('The selected page was closed');
  if (browserWebContentsRegistry.browserForConversation(args.browserId, args.conversation) !== page) throw new Error('The page changed conversations during selection');
  return result;
}
