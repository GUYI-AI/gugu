import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useErrorSummaryConsent } from '@/lib/diagnostics/errorSummaryConsent'
import { hasProductEventReceiver, productEventReporter } from '@/lib/diagnostics/productEvents'
import { Dialog, DialogContent, DialogContentArea, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { surveyOptions, type SurveyAnswers } from '../../../../../../shared/product-events'

export function FirstScreenSurvey() {
  const { eligible, context, decision } = useErrorSummaryConsent()
  if (!eligible || !context || context === 'anonymous' || decision !== 'allowed') return null
  if (!hasProductEventReceiver()) return null
  return <Survey key={context} />
}

function Survey() {
  const { translate } = useSessionMessages()
  const [report] = useState(productEventReporter)
  const [answers, setAnswers] = useState<SurveyAnswers>({})
  const [state, setState] = useState<'idle' | 'open' | 'done'>('idle')
  if (state === 'done') return null

  function finish(submit: boolean) {
    if (submit) report({ event: 'onboarding_answers', ...answers })
    setAnswers({})
    setState('done')
  }
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setState('open')}>{translate('survey.title')}</Button>
      <Dialog open={state === 'open'} onOpenChange={open => { if (!open) finish(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{translate('survey.title')}</DialogTitle>
            <DialogDescription>{translate('survey.note')}</DialogDescription>
          </DialogHeader>
          <DialogContentArea>
            <div className="flex flex-col gap-4">
              {(['discovery', 'role', 'purpose'] as const).map(field => (
                <fieldset key={field}>
                  <legend className="mb-2">{translate(`survey.${field}`)}</legend>
                  <div className="flex flex-wrap gap-2">
                    {surveyOptions[field].map(value => {
                      const selected = answers[field] === value
                      return <Button key={value} size="sm" variant={selected ? 'primary' : 'secondary'} aria-pressed={selected}
                        onClick={() => setAnswers({ ...answers, [field]: selected ? undefined : value })}>
                        {translate(`survey.${value}`)}
                      </Button>
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
          </DialogContentArea>
          <DialogFooter>
            <Button variant="ghost" onClick={() => finish(false)}>{translate('survey.skip')}</Button>
            <Button variant="primary" disabled={!Object.values(answers).some(Boolean)} onClick={() => finish(true)}>{translate('survey.send')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
