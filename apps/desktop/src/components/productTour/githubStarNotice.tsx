import '../../i18n/registerProductTourCatalog'
import { i18n } from '@/i18n'
import { CheckCircle2 } from '@/lib/icons'
import { notify } from '@/lib/notices'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL, readGithubStarState, recordStarred, recordStarShown, shouldOfferStar } from '../../lib/githubStar'
import { rendererLogger } from '../../lib/log'

const log = rendererLogger('github-star')

/**
 * The 「在 GitHub 上点 Star」 card, bottom right, until answered: Star opens the repository in the browser and never asks
 * again; 稍后 and ✕ just close it (the reminder a week later is decided by `shouldOfferStar`, from the showings counted).
 */
export async function offerGithubStar(userId: string, moment: 'tourDone' | 'launch'): Promise<void> {
  const now = Date.now()
  if (!shouldOfferStar(await readGithubStarState(), moment, now)) return
  await recordStarShown(userId, now)
  const t = i18n.getFixedT(null, 'productTour')
  notify({
    key: 'gugu.githubStar', position: 'bottom-right', duration: Infinity,
    icon: <CheckCircle2 size={16} />,
    title: t(moment === 'tourDone' ? 'star.tourDoneTitle' : 'star.reminderTitle'),
    description: t('star.body'),
    action: { label: t('star.star'), onClick: () => {
      openExternalLinkInBrowser(GUGU_REPO_URL)
      void recordStarred(userId).catch((error: unknown) => log.error({ error: String(error) }, 'remember star failed'))
    } },
    secondaryAction: { label: t('star.later'), onClick: () => undefined },
  })
}
