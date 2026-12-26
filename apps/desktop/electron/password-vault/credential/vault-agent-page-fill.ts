import type { WebContents } from 'electron';
import { assertCredentialWebsite } from '../../foundation/credential-website';
import { pageFillScript } from '../../foundation/page-fill-script';

/** Its own isolated world in the Agent's page: the page's scripts never see this code or its arguments. */
const FILL_WORLD = 998;

/** What the page calls each input, and which ones hide what is typed: for the person's card, never trusted. */
export type AgentPageReview = Readonly<{ documentId: string; frameId: string; passwordInputs: readonly boolean[]; labels: readonly string[] }>;

/** An input named by the Agent cannot be seen on the page. */
export class FillTargetUnseenError extends Error {}

/**
 * Fills the Agent's own tab, the way a person's autofill would: the inputs get the values, and the Agent goes on (clicks
 * the button, reads the result) with its own browser tools. Nothing is submitted here.
 */
export class AgentPageFill {
  constructor(private readonly contents: WebContents, private readonly origin: string) {
    assertCredentialWebsite(origin, origin);
  }
  /** The page is still on the website and its main document. */
  private assertPage(): void {
    if (this.contents.isDestroyed()) throw new Error('the browser tab was closed');
    assertCredentialWebsite(this.contents.getURL(), this.origin);
  }
  private frameId(): string { return `${this.contents.mainFrame.processId}:${this.contents.mainFrame.routingId}`; }
  private async run<T>(op: 'review' | 'fill' | 'present', selectors: string[], values?: string[], documentId?: string): Promise<T | null> {
    this.assertPage();
    const code = `(${pageFillScript.toString()})(${JSON.stringify(op)}, ${JSON.stringify(selectors)}, ${values ? JSON.stringify(values) : 'undefined'}, ${documentId ? JSON.stringify(documentId) : 'undefined'})`;
    return await this.contents.executeJavaScriptInIsolatedWorld(FILL_WORLD, [{ code }]) as T | null;
  }

  async review(fills: readonly string[]): Promise<AgentPageReview> {
    if (!fills.length || fills.length > 16) throw new Error('fill_targets_invalid');
    const value = await this.run<{ documentId: string; passwordInputs: boolean[]; labels: string[]; unseen?: boolean }>('review', [...fills]);
    if (value?.unseen) throw new FillTargetUnseenError();
    if (!value || typeof value.documentId !== 'string' || !Array.isArray(value.passwordInputs) || value.passwordInputs.length !== fills.length
      || !Array.isArray(value.labels) || value.labels.length !== fills.length) throw new Error('fill_targets_invalid');
    return Object.freeze({ documentId: value.documentId, frameId: this.frameId(), passwordInputs: Object.freeze([...value.passwordInputs]), labels: Object.freeze([...value.labels]) });
  }

  /** Into the reviewed document only; false when the page has moved on or its inputs changed. */
  async fill(review: AgentPageReview, fills: readonly string[], values: readonly Buffer[]): Promise<boolean> {
    if (this.frameId() !== review.frameId || values.length !== fills.length) return false;
    const text = values.map(value => value.toString('utf8'));
    try { return (await this.run<{ filled: boolean }>('fill', [...fills], text, review.documentId))?.filled === true }
    catch { return false }
    finally { text.fill('') }
  }

  /** Whether the page's current document still has a password input, and which document that is. */
  async passwordPresent(): Promise<{ documentId: string; passwordPresent: boolean } | undefined> {
    try { return (await this.run<{ documentId: string; passwordPresent: boolean }>('present', [])) ?? undefined }
    catch { return undefined }
  }
}
