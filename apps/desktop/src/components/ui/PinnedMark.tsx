import { useTranslation } from 'react-i18next'
import { Pin } from '@/lib/icons'

/**
 * @@@pinned-mark — what says a row is pinned, in every list (design review 12-06, B): a small muted pin at the row's end,
 * the conversation list (ListRow) and the group's topic column alike. ❌ A resting background tint (#2598's 置顶底色): it
 * sat under hover and selection and read as neither; ❌ a mark of each list's own.
 */
export function PinnedMark() {
  const { t } = useTranslation('messaging')
  const label = t('chatList.pinned')
  return (
    <span className="gg-pinned-mark" role="img" aria-label={label} title={label} data-pinned-mark="">
      <Pin size={12} strokeWidth={1.8} aria-hidden="true" />
    </span>
  )
}
