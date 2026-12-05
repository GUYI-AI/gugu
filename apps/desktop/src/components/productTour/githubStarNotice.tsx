import '../../i18n/registerProductTourCatalog'
import { i18n } from '@/i18n'
import { dismissNotice, notify } from '@/lib/notices'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL, readGithubStarState, recordStarred, recordStarShown, shouldOfferStar } from '../../lib/githubStar'
import { rendererLogger } from '../../lib/log'

const log = rendererLogger('github-star')
const STAR_NOTICE = 'gugu.githubStar'

/**
 * The 「在 GitHub 上点 Star」 card, in the top-right deck with the other cards that wait for an answer: Star opens the
 * repository in the browser and never asks again; 稍后 / ✕ put it in the bell (the reminder a week later is decided by
 * `shouldOfferStar`, from the showings counted).
 */
export async function offerGithubStar(userId: string, moment: 'tourDone' | 'launch'): Promise<void> {
  const now = Date.now()
  if (!shouldOfferStar(await readGithubStarState(), moment, now)) return
  await recordStarShown(userId, now)
  const t = i18n.getFixedT(null, 'productTour')
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key: STAR_NOTICE, tier: 'success', ongoing: true,
    title: () => t(moment === 'tourDone' ? 'star.tourDoneTitle' : 'star.reminderTitle'),
    description: () => t('star.body'),
    action: { label: () => t('star.star'), onClick: () => {
      openExternalLinkInBrowser(GUGU_REPO_URL)
      dismissNotice(STAR_NOTICE)
      void recordStarred(userId).catch((error: unknown) => log.error({ error: String(error) }, 'remember star failed'))
    } },
  })
}
