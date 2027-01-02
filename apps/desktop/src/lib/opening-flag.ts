/**
 * The phone's opening screen plays once: on the first open after an install, before the sign-in page.
 * `pending` is set only when the native sign-in store has never been written, so a device that ran the app
 * (signed in, signed out, or upgraded) never gets it.
 */
const KEY = 'gugu.opening'

export const markOpeningPending = (): void => localStorage.setItem(KEY, 'pending')
export const openingPending = (): boolean => localStorage.getItem(KEY) === 'pending'
export const clearOpening = (): void => localStorage.removeItem(KEY)

/** Read before the native store can answer: nothing stored at all means this may be the first open. */
export const openingMayBeAhead = (): boolean => localStorage.length === 0 || openingPending()
