import '../../i18n/registerAsksCatalog'
import { i18n } from '@/i18n'
import { Star } from '@/lib/icons'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL } from '../guguRepo'
import { dismissNotice, notify } from '../notices'

export const STAR_NOTICE = 'gugu.githubStar'

/** A card in the top-right deck: it covers nothing being worked on. Later and ✕ put it in the bell, as on every card. */
export function showGithubStarCard(onOpen: () => void): void {
  const t = i18n.getFixedT(null, 'asks')
  // The card stays up: its words are read when it is drawn, so a language switch redraws them.
  notify({
    key: STAR_NOTICE, tier: 'info', ongoing: true, icon: <Star size={16} />,
    title: () => t('star.title'), description: () => t('star.body'), link: GUGU_REPO_URL,
    action: {
      label: () => t('star.action'),
      onClick: () => { openExternalLinkInBrowser(GUGU_REPO_URL); onOpen(); dismissNotice(STAR_NOTICE) },
    },
  })
}
