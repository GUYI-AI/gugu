import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { platform } from '@/platform'
import { UI_EVENTS } from '@/lib/uiEvents'
import { GROUP_BUILD_STEPS } from '@/lib/groupTour'
import { fullProductTourSteps, resumableStep, TOUR_STEPS, useProductTourState, type ProductTourRequest } from '@/lib/productTour'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsPrimitives'
import '../productTour/catalog'
import { groupTourTopicAvailability, productTourRoute } from '../productTour/groupTourTargets'
import { availableTourSteps } from '../productTour/tourTargets'

export function HelpSection() {
  const { t } = useTranslation('productTour')
  const { user } = useAuth()
  const tour = useProductTourState(user?.id ?? null)
  // Progress not read yet (or unreadable): no 「继续」 entry until it is.
  const progress = tour.state === 'value' ? tour.value : null
  const resume = resumableStep(progress)
  const sidebar = resume ? availableTourSteps({ reveal: false }) : []
  const freshGroup = !progress?.chatId && GROUP_BUILD_STEPS.includes(resume as never)
  const topicAvailable = groupTourTopicAvailability(progress?.chatId, freshGroup, progress?.topicAvailable)
  const route = productTourRoute(sidebar.length ? fullProductTourSteps(sidebar) : TOUR_STEPS, topicAvailable)
  function request(detail: ProductTourRequest) {
    window.dispatchEvent(new Event(UI_EVENTS.closeSettings))
    window.dispatchEvent(new CustomEvent(UI_EVENTS.reopenProductTour, { detail }))
  }
  return <SettingsPage>
    {platform.kind === 'electron' && <SettingsGroup>
      {resume && <SettingsRow data-testid="help-tour-resume"
        title={t('help.resume', { current: Math.max(1, route.indexOf(resume) + 1), total: route.length })}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'resume', step: resume, chatId: progress?.chatId, topicAvailable })} />}
      <SettingsRow data-testid="help-tour-restart" title={t('help.restart')}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'restart' })} />
      <SettingsRow data-testid="help-tour-group" title={t('help.group')}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'group' })} />
    </SettingsGroup>}
    <SettingsGroup>
      <SettingsRow
        data-testid="about-feedback"
        title={t('shell.feedback', { ns: 'main' })}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => window.dispatchEvent(new Event(UI_EVENTS.sessionpageOpenFeedback))}
      />
    </SettingsGroup>
  </SettingsPage>
}
