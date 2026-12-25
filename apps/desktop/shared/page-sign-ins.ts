/** What a signed-in account is, as its page said while it showed it: the switcher's row for it. Not a secret. */
export type PageSpace = { kind: 'personal' | 'organization'; name: string | null }
/** An account signed in on this device (electron/page-sign-ins.ts list; the phone's own): null `space` until its page has said.
 *  `phone`: the masked number of an account that has no email, for its row. */
export type ListedPageSignIn = { accountId: string; email: string | null; phone?: string; space: PageSpace | null }
