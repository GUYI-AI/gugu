import { useCapability } from '@/lib/installationCapabilities'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { appVersion } from '../lib/appVersion'
import { submitFeedback } from '../lib/diagnostics/feedback'
import { rendererLogger } from '../lib/log'
import { getCurrentAuthUserId } from '../lib/supabase'
import { Button } from './ui/Button'

const safeReactMessages = new Set([
  'Maximum update depth exceeded.',
  'Too many re-renders. React limits the number of renders to prevent an infinite loop.',
  "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
])
const log = rendererLogger('shell/error-feedback')
const networkFailures = new Set(['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.',
  'TypeError: Failed to fetch', 'TypeError: Load failed', 'TypeError: NetworkError when attempting to fetch resource.',
])

function describeError(error: Error, stack: string) {
  const message = safeReactMessages.has(error.message) ? error.message : 'Main screen render error (details omitted).'
  // Only React frame names, never the file, URL, source positions, props or the JavaScript error stack.
  const components = [...stack.matchAll(/^[ \t]*(?:at )?([A-Z][A-Za-z0-9_$]{0,63})(?:(?: \(|@)[^\r\n]*)?[ \t]*$/gm)]
    .slice(0, 12).map((frame) => frame[1])
  return [message, 'React components: ' + (components.length ? components.join(' → ') : 'unavailable')]
}

export function ShellErrorFeedback({ error, caught, userId, os }: {
  error: Error
  caught: { stack: string; time: string }
  userId: string
  os: 'android' | 'ios'
}) {
  const { t } = useTranslation('main')
  const [state, setState] = useState<'ready' | 'sending' | 'sent' | 'failed' | 'network-failed'>('ready')
  if (!useCapability('feedback')) return null
  const submit = async () => {
    setState('sending')
    try {
      const version = await appVersion.fetch()
      if (await getCurrentAuthUserId() !== userId) throw new Error('Not authenticated')
      const content = [...describeError(error, caught.stack), 'Version: ' + version, 'Platform: ' + os, 'Time: ' + caught.time].join('\n')
      await submitFeedback({ userId, content, module: 'app', screenshotPaths: [], appVersion: version, platform: 'capacitor', diagnostics: {} })
      setState('sent')
    } catch (err) {
      const message = err instanceof Error ? err.message : ''
      const network = networkFailures.has(message)
      // Only exact browser transport diagnostics are safe to record; never include request or backend text.
      log.warn(network ? { message } : {}, 'error summary delivery failed')
      setState(network ? 'network-failed' : 'failed')
    }
  }
  const failure = state === 'network-failed' ? t('errorBoundary.shell.feedbackOffline')
    : state === 'failed' ? t('errorBoundary.shell.feedbackFailed') : null
  return (
    <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
      <Button onClick={submit} disabled={state === 'sending' || state === 'sent'}>
        {t(state === 'sent' ? 'errorBoundary.shell.feedbackSent' : state === 'sending' ? 'errorBoundary.shell.feedbackSending' : 'errorBoundary.shell.feedbackSend')}
      </Button>
      <p className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{t('errorBoundary.shell.feedbackNote')}</p>
      {failure && <p role="status" className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--danger-fg)]">{failure}</p>}
    </div>
  )
}
