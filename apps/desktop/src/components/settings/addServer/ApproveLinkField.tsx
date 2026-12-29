import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { parseGuguLink } from '@gugu/core/shared/ui/guguLink'
import { ServerLoginApproveSheet } from '../../../mobile/server-login/ServerLoginApproveSheet'
import { Field } from '../../ui/Field'

/**
 * gugu-dev#2918 — approve the machine from the link its terminal printed. Supabase gateways do not let the browser page
 * submit its form, so a self-hosted desktop takes the link here. The approval opens from this field to stay above Settings.
 */
export function ApproveLinkField() {
  const { t } = useTranslation('settings')
  const [link, setLink] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [code, setCode] = useState<string | null>(null)

  const read = (value: string) => {
    setLink(value)
    setInvalid(false)
    // A terminal can wrap the link over several lines.
    const pasted = value.replace(/\s+/g, '')
    if (!pasted) return
    const target = parseGuguLink(pasted, { supabaseUrl: getSupabaseUrl() })
    if (target?.kind !== 'server-login' || !target.code) {
      setInvalid(true)
      return
    }
    setLink('')
    setCode(target.code)
  }

  return (
    <>
      <Field.Root invalid={invalid}>
        <Field.Input
          value={link}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          aria-label={t('devices.addServer.oneLine.approveLink')}
          placeholder={t('devices.addServer.oneLine.approveLink')}
          data-testid="add-server-approve-link"
          onChange={(event) => read(event.currentTarget.value)}
        />
        {invalid && <Field.Error match>{t('devices.addServer.oneLine.approveLinkInvalid')}</Field.Error>}
      </Field.Root>
      <ServerLoginApproveSheet code={code} onDone={() => setCode(null)} />
    </>
  )
}
