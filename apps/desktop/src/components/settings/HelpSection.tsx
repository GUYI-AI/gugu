import { useCapability } from '@/lib/installationCapabilities'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { platform } from '@/platform'
import { UI_EVENTS } from '@/lib/uiEvents'
import { FIRST_AGENT_STEPS, INTERFACE_TOUR_STEPS, interfaceTourStep, resumableStep, useProductTourState, type ProductTourRequest } from '@/lib/productTour'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsPrimitives'
import '../../i18n/registerProductTourCatalog'

export function HelpSection() {
  const { t } = useTranslation('productTour')
  const feedback = useCapability('feedback')
  const { user } = useAuth()
  const tour = useProductTourState(user?.id ?? null)
  // Progress not read yet (or unreadable): no 「继续」 entry until it is.
  const progress = tour.state === 'value' ? tour.value : null
  const resume = resumableStep(progress)
  const resumeRoute = resume && interfaceTourStep(resume) ? INTERFACE_TOUR_STEPS : FIRST_AGENT_STEPS
  function request(detail: ProductTourRequest) {
    window.dispatchEvent(new Event(UI_EVENTS.closeSettings))
    window.dispatchEvent(new CustomEvent(UI_EVENTS.reopenProductTour, { detail }))
  }
  return <SettingsPage>
    {platform.kind === 'electron' && <SettingsGroup>
      {resume && <SettingsRow data-testid="help-tour-resume"
        title={t('help.resume', { current: Math.max(1, resumeRoute.findIndex((step) => step === (resumeRoute === FIRST_AGENT_STEPS && progress?.launch ? 'working' : resume)) + 1), total: resumeRoute.length })}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'resume', step: resume, chatId: progress?.chatId, launch: progress?.launch })} />}
      <SettingsRow data-testid="help-tour-restart" title={t('help.restart')}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'restart' })} />
      <SettingsRow data-testid="help-tour-group" title={t('help.group')}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => request({ mode: 'group' })} />
    </SettingsGroup>}
    {feedback && <SettingsGroup>
      <SettingsRow
        data-testid="about-feedback"
        title={t('shell.feedback', { ns: 'main' })}
        control={<ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />}
        onClick={() => window.dispatchEvent(new Event(UI_EVENTS.sessionpageOpenFeedback))}
      />
    </SettingsGroup>}
  </SettingsPage>
}
