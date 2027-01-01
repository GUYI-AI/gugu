import { useState } from 'react'
import { useAvatarTheme } from '@/lib/avatarTheme'
import { organizationInitial, organizationLogo, type OrganizationLogos } from '@/lib/brand'
import './OrganizationMark.css'

/** Use the row's own marks, never the brand of the account viewing the row. */
export function OrganizationMark({ name, className = '', ...marks }: OrganizationLogos & { name: string; className?: string }) {
  const theme = useAvatarTheme()
  const src = organizationLogo(marks)?.[theme]
  const [failed, setFailed] = useState<string>()
  const picture = src && src !== failed
  return <span className={`gg-organization-mark gg-avatar-shape ${className}`} data-logo={picture ? '' : undefined} aria-hidden="true">
    {picture ? <img key={src} src={src} alt="" draggable={false} onError={() => setFailed(src)} /> : organizationInitial(name)}
  </span>
}
