/**
 * @@@in-view - a conversation I am looking at the end of is read as its messages come, whichever of its two channels
 * brings them first. This is the one place that decides it. What may change the answer only asks again: a message landed
 * in its window, its cell changed, the app came to the front, it was scrolled to its end, it was put on screen, or its
 * own channel became current. A conversation that is not current draws what it has, not what there is: it is not read.
 */
export function createInView(at: {
  /** It is drawn somewhere, and the app is in front. */
  onScreen: (id: string) => boolean
  /** It follows its newest message, and no jump to its first unread one is under way. */
  atEnd: (id: string) => boolean
  /** Its own channel stands, and everything before that was read (conversationChannel.ts). */
  isCurrent: (id: string) => boolean
  /** The newest message its window holds, 0 for none. */
  newest: (id: string) => number
  saw: (id: string, seq: number, toEnd: true) => void
}) {
  return (id: string): void => {
    if (at.onScreen(id) && at.atEnd(id) && at.isCurrent(id)) at.saw(id, at.newest(id), true)
  }
}
