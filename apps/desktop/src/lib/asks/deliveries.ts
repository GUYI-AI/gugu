/** Counts the days a delivery was opened and, when it is due and the moment is quiet, asks. */
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { support } from '@/features/support/supportApi'
import { rendererLogger } from '../log'
import { replicaAccount } from '../replica'
import { showGithubStarCard } from './githubStarCard'
import { brand } from '../brand'
import { busyReason } from './quiet'
import { localDay, starDue, withDeliveryDay } from './rules'
import { readRecord, saveDeliveryDays, saveStarOpened, saveStarShown } from './state'

const log = rendererLogger('asks')

/** Time to look at what was opened before anything else asks for attention. */
export const PAUSE_MS = 20_000
let pending: ReturnType<typeof setTimeout> | undefined

export async function countDelivery(chatId: string): Promise<void> {
  const userId = replicaAccount().id
  if (!userId) return
  // The support chat is where something is wrong: nothing there counts. An installation without that service has none.
  if (await capabilityOffered('support') && (await support.fetch())?.chatId === chatId) return
  const today = localDay(Date.now())
  const record = await readRecord()
  if (record.star) return // Asked already: nothing left to count for.
  const days = withDeliveryDay(record.days, today) === record.days ? record.days
    : await saveDeliveryDays(userId, (saved) => withDeliveryDay(saved, today))
  if (!starDue(record.star, days, today)) return
  clearTimeout(pending)
  pending = setTimeout(() => {
    void offerStar(userId).catch((error: unknown) => log.error({ error: String(error) }, 'offer the GitHub star card failed'))
  }, PAUSE_MS)
}

/** A bad moment drops this chance; the next delivery opened brings another. */
async function offerStar(userId: string): Promise<void> {
  // An organization that set its own look does not send its members to this project.
  if (!brand().repo) return
  // Read again: another device may have shown it during the pause.
  const { star, days } = await readRecord(true)
  if (replicaAccount().id !== userId || !starDue(star, days, localDay(Date.now()))) return
  const busy = busyReason(Date.now())
  if (busy) { log.info({ busy }, 'not a good moment to ask'); return }
  // Recorded first: quitting with the card up still counts as its one showing.
  await saveStarShown(userId, Date.now())
  showGithubStarCard(userId, () => {
    void saveStarOpened(userId, Date.now()).catch((error: unknown) => log.error({ error: String(error) }, 'record the star click failed'))
  })
}
