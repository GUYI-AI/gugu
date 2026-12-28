import '../../i18n/registerAsksCatalog'
import { i18n } from '@/i18n'
import { Star } from '@/lib/icons'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL } from '../guguRepo'
import { dismissNotice, notify } from '../notices'

const STAR_NOTICE = 'gugu.githubStar'

/** A card in the top-right deck: it covers nothing being worked on. Later and ✕ put it in the bell, as on every card. */
export function showGithubStarCard(userId: string, onOpen: () => void): void {
  const t = i18n.getFixedT(null, 'asks')
  // A card put off stays off the deck on this computer, so its key says whose it is.
  const key = `${STAR_NOTICE}:${userId}`
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key, tier: 'info', ongoing: true, icon: <Star size={16} />,
    title: () => t('star.title'), description: () => t('star.body'), link: GUGU_REPO_URL,
    action: {
      label: () => t('star.action'),
      onClick: () => { openExternalLinkInBrowser(GUGU_REPO_URL); onOpen(); dismissNotice(key) },
    },
  })
}
