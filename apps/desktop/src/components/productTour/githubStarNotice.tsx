import '../../i18n/registerProductTourCatalog'
import { i18n } from '@/i18n'
import { dismissNotice, notify } from '@/lib/notices'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { Star } from '@/lib/icons'
import { GUGU_REPO_URL, readGithubStarState, recordStarShown, shouldOfferStar } from '../../lib/githubStar'

const STAR_NOTICE = 'gugu.githubStar'

/**
 * The 「在 GitHub 上点 Star」 card, in the top-right deck with the other cards that wait for an answer: Star opens the
 * repository in the browser and closes it; 稍后 / ✕ put it in the bell. Once per account (`shouldOfferStar`).
 */
export async function offerGithubStar(userId: string): Promise<void> {
  if (!shouldOfferStar(await readGithubStarState())) return
  await recordStarShown(userId, Date.now())
  const t = i18n.getFixedT(null, 'productTour')
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key: STAR_NOTICE, tier: 'success', ongoing: true, icon: <Star size={16} />,
    title: () => t('star.title'), description: () => t('star.body'),
    action: { label: () => t('star.star'), onClick: () => { openExternalLinkInBrowser(GUGU_REPO_URL); dismissNotice(STAR_NOTICE) } },
  })
}
