import { useTranslation } from 'react-i18next'
import { IconButton } from '@/components/ui/IconButton'
import { SearchGlyph } from '@renderer/lib/ui/search-glyph'
import { openGlobalSearch } from '@renderer/features/global-search/search-session'

export function PhoneSearchButton() {
  const { t } = useTranslation('messaging')
  return (
    <IconButton className="gg-phone-nav-search" data-testid="phone-list-search" aria-label={t('chatList.search')}
      onPointerDown={(event) => event.preventDefault()} onClick={() => openGlobalSearch()}>
      <SearchGlyph />
    </IconButton>
  )
}
