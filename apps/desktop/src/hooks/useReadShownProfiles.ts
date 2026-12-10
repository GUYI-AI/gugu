import { useEffect, useRef } from 'react'
import { rendererLogger } from '@/lib/log'
import { readPeopleInto } from '@/lib/account/readPeopleInto'
import { useChatStore } from '@/store/chatContext'

const log = rendererLogger('identity/shown-profiles')

/**
 * @@@profile-read-on-show — a surface that shows the profiles of people whose changes nobody tells me of (somebody else's
 * agent: its visibility, its machine) reads them when it opens, held or not, all in one read; what is held is drawn until
 * it answers. While it stays open only people new to it are read; someone who left it and is shown again is new. Empty `ids` = closed.
 * My own agents and my friends need none: each change of theirs reaches me as an account event.
 */
export function useReadShownProfiles(ids: readonly string[], reader: string): void {
  const { getImRepository } = useChatStore('getImRepository')
  const asked = useRef(new Set<string>())
  const key = [...new Set(ids)].sort().join(',')
  useEffect(() => {
    const shown = key ? key.split(',') : []
    const unread = shown.filter((id) => !asked.current.has(id))
    asked.current = new Set(shown)
    if (unread.length === 0) return
    void getImRepository()
      .then((repository) => readPeopleInto(repository, unread, reader))
      .catch((error: unknown) => log.error({ reader, people: unread.length, error }, 'reading the profiles shown failed'))
  }, [getImRepository, key, reader])
}
