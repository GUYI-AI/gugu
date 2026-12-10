import { useCallback, useEffect, useRef } from 'react'
import { rendererLogger } from '@/lib/log'
import { readPeopleInto } from '@/lib/account/readPeopleInto'
import { onLink } from '@/lib/connection/connectionOwner'
import { useChatStore } from '@/store/chatContext'

const log = rendererLogger('identity/shown-profiles')

/**
 * @@@profile-read-on-show — a surface that shows the profiles of people whose changes nobody tells me of (somebody else's
 * agent: its visibility, its machine) reads them when it opens, held or not, all in one read; what is held is drawn until
 * it answers. While it stays open only people new to it are read; someone who left it and is shown again is new. Empty `ids` = closed.
 * The link coming up again reads everyone shown: what changed while it was not up was not said. ❌ `onBack`: leaving the
 * app and returning misses nothing while the link stands.
 * My own agents and my friends need none: each change of theirs reaches me as an account event.
 */
export function useReadShownProfiles(ids: readonly string[], reader: string): void {
  const { getImRepository } = useChatStore('getImRepository')
  const asked = useRef(new Set<string>())
  const key = [...new Set(ids)].sort().join(',')
  const read = useCallback((people: readonly string[]) => {
    if (people.length === 0) return
    void getImRepository()
      .then((repository) => readPeopleInto(repository, people, reader))
      .catch((error: unknown) => log.error({ reader, people: people.length, error }, 'reading the profiles shown failed'))
  }, [getImRepository, reader])
  useEffect(() => {
    const shown = key ? key.split(',') : []
    const unread = shown.filter((id) => !asked.current.has(id))
    asked.current = new Set(shown)
    read(unread)
  }, [key, read])
  useEffect(() => onLink((link) => { if (link === 'up') read([...asked.current]) }), [read])
}
