import '../../i18n/registerProductTourCatalog'
import { i18n } from '@/i18n'
import { dismissNotice, notify, persistentNotices, type Notice } from '@/lib/notices'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { Star } from '@/lib/icons'
import { GUGU_REPO_URL, readGithubStarState, recordStarShown, shouldOfferStar } from '../../lib/githubStar'

const STAR_NOTICE = 'gugu.githubStar'
export const GROUP_TOUR_DONE_NOTICE = 'group-tour-done'
const pendingStarOffers = new Map<string, Promise<void>>()
let groupCompletionOwner: string | undefined

/** Group completion never offers a Star of its own. If a full-tour offer is still arriving, let it land first. */
export function notifyGroupTourDone(userId: string, notice: Notice): void {
  const publish = () => { groupCompletionOwner = userId; notify(notice) }
  const pending = pendingStarOffers.get(userId)
  if (pending) void pending.then(publish, publish)
  else publish()
}

/** Leave the import watch dormant while the Star card is in the deck (closed, deferred or absent all release it). */
export function afterGithubStar(offer: Promise<void>, start: () => void): () => void {
  let active = true
  let stop: (() => void) | undefined
  const check = () => {
    if (!active || persistentNotices.read().some(notice => notice.key === STAR_NOTICE && !notice.deferred)) return
    active = false
    stop?.()
    start()
  }
  const wait = () => {
    if (!active) return
    stop = persistentNotices.subscribe(check)
    check()
  }
  void offer.then(wait, wait)
  return () => { active = false; stop?.() }
}

/**
 * The 「在 GitHub 上点 Star」 card, in the top-right deck with the other cards that wait for an answer: Star opens the
 * repository in the browser and closes it; 稍后 / ✕ put it in the bell. Once per account (`shouldOfferStar`).
 */
export function offerGithubStar(userId: string): Promise<void> {
  const pending = pendingStarOffers.get(userId)
  if (pending) return pending
  const offer = showGithubStar(userId).finally(() => { pendingStarOffers.delete(userId) })
  pendingStarOffers.set(userId, offer)
  return offer
}

async function showGithubStar(userId: string): Promise<void> {
  if (!shouldOfferStar(await readGithubStarState())) return
  await recordStarShown(userId, Date.now())
  const t = i18n.getFixedT(null, 'productTour')
  const groupCompletion = groupCompletionOwner === userId
    ? persistentNotices.read().find(({ key, deferred }) => key === GROUP_TOUR_DONE_NOTICE && !deferred)
    : undefined
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key: STAR_NOTICE, tier: 'success', ongoing: true, icon: <Star size={16} />,
    title: () => t('star.title'), description: () => t('star.body'),
    action: { label: () => t('star.star'), onClick: () => { openExternalLinkInBrowser(GUGU_REPO_URL); dismissNotice(STAR_NOTICE) } },
  })
  // The deck shows the latest addition. Preserve an already visible group completion without reopening the bell.
  if (groupCompletion) {
    dismissNotice(GROUP_TOUR_DONE_NOTICE)
    notify(groupCompletion)
  }
}
