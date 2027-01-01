import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Pencil } from '@/lib/icons'
import { Button } from '../ui/Button'
import { SettingsToggleRow } from './groupSettingsUi'

/** Shared by the two integrations inside the existing group, topic and private chat page stacks. */
export function IntegrationTitle({ parent, title }: { parent: string; title: string }) {
  return <span className="flex min-w-0 items-center gap-2">
    <span className="truncate font-normal text-[var(--muted-fg)]">{parent}</span>
    <span aria-hidden className="text-[var(--faint-fg)]">/</span>
    <span className="truncate">{title}</span>
  </span>
}

export function IntegrationHeader({ avatar, name, subtitle, editLabel, editing, onEdit }: {
  avatar: ReactNode
  name: string
  subtitle: ReactNode
  editLabel: string
  editing: boolean
  onEdit?: (editing: boolean) => void
}) {
  const { t } = useTranslation('messaging')
  return <div className="flex flex-wrap items-center gap-3 pt-3 pb-3">
    {avatar}
    <div className="min-w-0 flex-[1_0_6rem] [overflow-wrap:anywhere]">
      <h2 className="text-[length:var(--font-heading)] leading-[var(--lh-heading)] font-semibold">{name}</h2>
      <div className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]">{subtitle}</div>
    </div>
    {onEdit && <Button size="md" className="ms-auto max-w-full whitespace-normal" data-testid="integration-edit" aria-expanded={editing}
      onClick={() => onEdit(!editing)}>
      {!editing && <Pencil size={15} />}{editing ? t('common.done') : editLabel}
    </Button>}
  </div>
}

export function IntegrationSection({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="min-w-0 [overflow-wrap:anywhere]">
    {title && <h3 className="mt-4 mb-1 text-[length:var(--font-caption)] leading-[var(--lh-caption)] font-medium text-[var(--muted-fg)]">{title}</h3>}
    <div className="divide-y divide-[var(--border)] rounded-xl bg-[var(--muted)] px-3 text-[length:var(--font-body)] leading-[var(--lh-body)]">
      {children}
    </div>
  </section>
}

export function IntegrationRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex min-h-11 items-center justify-between gap-3 py-2">
    <span className="max-w-[45%]">{label}</span>
    <span className="min-w-0 text-end text-[var(--muted-fg)]">{children}</span>
  </div>
}

export function IntegrationLink({ icon, label, children, testId, onClick }: {
  icon?: ReactNode; label: string; children?: ReactNode; testId: string; onClick: () => void
}) {
  return <div>
    <Button variant="ghost" size="option" className="w-full gap-2 border-0 px-0 text-[var(--fg)] [&_svg]:shrink-0 [&_svg]:text-[var(--muted-fg)]"
      data-testid={testId} onClick={onClick}>
      {icon}<span className="min-w-0 text-start">{label}</span>
      {children}
      <ChevronRight className="ms-auto" size={16} />
    </Button>
  </div>
}

export function IntegrationSwitch({ label, hint, checked, onChange }: {
  label: string; hint?: string; checked: boolean; onChange: (next: boolean) => void
}) {
  return <SettingsToggleRow title={label} ariaLabel={label} description={hint} checked={checked} onChange={onChange} />
}

export function IntegrationDelete({ label, hint, testId, onClick }: {
  label: string; hint: string; testId: string; onClick: () => void
}) {
  return <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
    <span className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{hint}</span>
    <Button variant="ghost" size="sm" data-testid={testId} className="ms-auto px-0 text-[var(--danger-fg)] hover:underline" onClick={onClick}>{label}</Button>
  </div>
}
