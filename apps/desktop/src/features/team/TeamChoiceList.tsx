import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { groupAvatarColorIndex } from '@gugu/core/shared/ui/groupAvatar'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { ArrowRight } from '@/lib/icons'
import { teamRoleLabel } from './copy'
import type { TeamChoice } from './types'

export function TeamChoiceList({ choices, busy, onChoose, onChangeEmail }: {
  choices: TeamChoice[]
  busy: boolean
  onChoose: (id: string) => Promise<void>
  onChangeEmail: () => void
}) {
  const { t } = useTranslation('team')
  const [query, setQuery] = useState('')
  const [entering, setEntering] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const term = query.trim().toLocaleLowerCase()
  const shown = choices.filter(team => team.team_name.toLocaleLowerCase().includes(term))
  async function enter(id: string) {
    if (busy || entering) return
    setEntering(id)
    try { await onChoose(id) } finally { setEntering(null) }
  }
  function keyboard(event: KeyboardEvent<HTMLElement>) {
    const rows = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
    const current = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? Math.min(current + 1, rows.length - 1) : current < 0 ? rows.length - 1 : Math.max(0, current - 1)
      rows[next]?.focus()
    } else if (event.key === 'Enter' && event.target === search.current) {
      event.preventDefault()
      rows[0]?.click()
    } else if (event.key === 'Escape' && query) {
      event.preventDefault(); setQuery(''); search.current?.focus()
    }
  }
  return <div className="gg-team-chooser">
    {choices.length > 6 && <SearchField ref={search} placeholder={t('searchTeams')} value={query} disabled={busy}
      onValueChange={setQuery} onKeyDown={keyboard} />}
    <div className="gg-team-choice-list" ref={list} role="group" aria-label={t('chooseTeam')}>
      {shown.map(team => {
        const role = teamRoleLabel(team.role, t)
        const state = team.member_state === 'active' ? role : t(team.member_state === 'provisioning' ? 'loading' : team.member_state)
        const index = team.team_name.toLocaleLowerCase().indexOf(term)
        const tone = `var(--avatar-group-text-${groupAvatarColorIndex(team.team_id) + 1})`
        return <Button key={team.team_id} type="button" variant="ghost" className="gg-team-choice-row"
          disabled={busy || entering !== null || team.member_state !== 'active'} aria-label={`${team.team_name} ${state}`} aria-busy={entering === team.team_id || undefined}
          onKeyDown={keyboard} onClick={() => { void enter(team.team_id) }}>
          <span className="gg-team-choice-avatar" aria-hidden="true" style={{ '--team-choice-avatar': tone } as CSSProperties}>{Array.from(team.team_name.trim())[0]}</span>
          <span className="gg-team-choice-name" title={team.team_name}>{term && index >= 0 ? <>{team.team_name.slice(0, index)}<mark>{team.team_name.slice(index, index + term.length)}</mark>{team.team_name.slice(index + term.length)}</> : team.team_name}</span>
          <span className="gg-team-choice-role">{state}</span>
          {entering === team.team_id && <LoadingIndicator size="inline" ariaLabel={t('loading')} />}
          <ArrowRight className="gg-team-choice-arrow" size={16} aria-hidden="true" />
        </Button>
      })}
      {shown.length === 0 && <p className="gg-team-choice-empty" role="status">{t('noMatchingTeam', { query: query.trim() })}</p>}
    </div>
    <div className="gg-team-choice-alternative"><span>{t('notYourTeams')}</span><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onChangeEmail}>{t('useAnotherEmail')}</Button></div>
  </div>
}
