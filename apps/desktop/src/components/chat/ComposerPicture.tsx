import type { ComponentProps } from 'react'
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components'
import { useLocale } from '@/i18n'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'

/** The message box by itself, for a page that only shows how it will look. */
export function ComposerPicture(props: ComponentProps<typeof ChatComposer>) {
  const { resolvedLocale } = useLocale()
  return <MessageProvider locale={resolvedLocale} translate={translateSessionMessage}><ChatComposer {...props} /></MessageProvider>
}
