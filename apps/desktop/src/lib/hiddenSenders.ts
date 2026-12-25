/**
 * @@@safety — whose messages are not shown right now. `lib/safety` supplies it from the block list; the list and timeline
 * modules read it here, so none of them pulls the database client in.
 */
const NOBODY: ReadonlySet<string> = new Set()
let read: () => ReadonlySet<string> = () => NOBODY

export const provideHiddenSenders = (source: () => ReadonlySet<string>): void => { read = source }
export const hiddenSenders = (): ReadonlySet<string> => read()
