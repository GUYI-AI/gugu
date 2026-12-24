import { modelSourceTag } from '@gugu/session-ui/styles/recipes/menu'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { Check } from '@/lib/icons'
import './phone-composer-controls.css'

export function PhoneComposerChoice({ id, dimension, name, description, rate, tag, icon, selected, disabled, disabledReason, onClick, testId = 'agent-watch-create-target-choice', source }: {
  id: string; dimension: string; name: string; description?: string | null; rate?: string; tag?: string; icon?: ReactNode
  selected?: boolean; disabled?: boolean; disabledReason?: string; onClick: () => void; testId?: string; source?: 'harness' | 'gugu'
}) {
  return <Button variant="ghost" className="gg-phone-composer-choice" role="radio" aria-checked={!!selected} disabled={disabled} disabledReason={disabledReason}
    data-testid={testId} data-source={source} data-dimension={dimension} data-option-id={id} data-selected={selected || undefined} onClick={onClick}>
    {icon}<span className="gg-phone-composer-choice-body"><span className="gg-phone-composer-choice-name">{name}</span>
      {description && <span className="gg-phone-composer-choice-description">{description}</span>}</span>
    {tag && <span className={`gg-phone-composer-choice-tag ${modelSourceTag}`} data-slot="composer-model-tag" title={tag}>{tag}</span>}
    {rate && <span className="gg-phone-composer-choice-rate">{rate}</span>}{selected !== undefined && <Check className="gg-phone-composer-choice-check" aria-hidden="true" />}
  </Button>
}
