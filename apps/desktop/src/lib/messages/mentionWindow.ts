import { z } from 'zod'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'
import type { ChannelMessage } from '../channelMessageRow'

const count = z.number().int().nonnegative()
const version = z.object({ seat: z.string().regex(/^\d+$/), rev: count, floor: count })
const items = z.array(z.object({ id: z.string().min(1), seq: count.positive(), album: z.string().optional() }))
export const mentionPage = version.extend({ items: items.max(100), more: z.boolean() })
const delta = version.extend({ acked: items, items: items.max(100).optional(), more: z.boolean().optional() })
type Page = z.infer<typeof mentionPage>
export type MentionBatch = Pick<Page, 'seat' | 'items' | 'more'>
type Target = Page['items'][number]
const key = (viewer: string, chat: string) => JSON.stringify([viewer, chat])
const listeners = new Set<() => void>()
const active = new Map<string, ReturnType<typeof attachMentions>>()
export function watchMentions(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const mentionsFor = (viewer: string, chat: string) => active.get(key(viewer, chat))
const same = (a: Target, b: Target) => a.id === b.id || (!!a.album && a.album === b.album)

function named(message: NonNullable<ChannelMessage['message']>, viewer: string) {
  return !message.is_mine && !message.is_whisper && !message.unreadable && !message.thread_root_id
    && !message.client_message_id?.startsWith('session-import-root:') && !isPendingDelivery(message)
    && (message.to_user_ids?.includes(viewer) || message.to_user_ids?.includes('*'))
}

function liveTarget({ message, id, seq }: ChannelMessage, viewer: string): Target | undefined {
  if (!message || !named(message, viewer)) return
  const album = message.content_type === 'attachment' && message.send_group_size && message.send_group_id
    ? message.sender_user_id + ':' + message.send_group_id : undefined
  return { id, seq, album }
}

/** Owned by the existing open line. A list carries only a revision, never an instruction to fetch inactive chats. */
export function attachMentions(viewer: string, chat: string, reopen: () => void) {
  const id = key(viewer, chat)
  let page: Page | undefined, latest = 0, repairing = false
  let ahead: z.infer<typeof version> | undefined
  const settled = new Set<string>()
  const remember = (item: Target) => settled.add(item.album ?? item.id)
  const publish = (next?: Page) => {
    page = next && { ...next, items: next.items.filter(i => i.seq > next.floor && !settled.has(i.album ?? i.id)) }
    listeners.forEach(notify => notify())
  }
  const repair = () => {
    if (!repairing) { repairing = true; reopen() }
  }
  const state = {
    snapshot: () => page,
    close() {
      if (active.get(id) === state) { active.delete(id); publish() }
    },
    open(next: Page | undefined, latestSeq: number, pending?: MentionBatch) {
      repairing = false
      if (page && next && (BigInt(page.seat) > BigInt(next.seat) || (page.seat === next.seat && page.rev > next.rev))) { repair(); return }
      if (page?.seat !== next?.seat) settled.clear()
      if (pending && pending.seat === next?.seat) pending.items.forEach(remember)
      latest = latestSeq
      publish(next)
      if (ahead) state.check(ahead)
      ahead = undefined
    },
    check(value: unknown) {
      if (value === undefined) return
      if (value === null) { publish(); return }
      const meta = version.parse(value)
      if (!page) { ahead = meta; return }
      if (BigInt(meta.seat) > BigInt(page.seat)) { publish(); repair() }
      else if (meta.seat === page.seat && meta.rev > page.rev) repair()
    },
    read(value: unknown) {
      const d = delta.parse(value)
      if (!page || page.seat !== d.seat) { state.check(d); return }
      if (d.rev <= page.rev) return
      d.acked.forEach(remember)
      if (!d.items && (d.rev !== page.rev + 1 || (page.more && page.items.some(i => d.acked.some(a => same(i, a)))))) repair()
      publish({ ...page, rev: d.rev, floor: d.floor, items: d.items ?? page.items, more: d.more ?? page.more })
    },
    seen(batch: MentionBatch) {
      if (page?.seat !== batch.seat) return
      batch.items.forEach(remember)
      publish(page)
    },
    land(rows: ChannelMessage[]) {
      if (!page) return
      const next = { ...page, items: [...page.items] }
      for (const row of rows) {
        const { message, id, seq } = row
        if (!message || message.retracted_at) {
          const removed = next.items.find(i => i.id === id)
          if (removed && (next.more || removed.album)) repair()
          next.items = next.items.filter(i => i.id !== id)
        } else if (seq > latest && seq > next.floor) {
          const target = liveTarget(row, viewer)
          if (!target || settled.has(target.album ?? id) || next.items.some(i => same(i, target))) continue
          if (next.more || next.items.length === 100) next.more = true
          else next.items.push(target)
        }
      }
      latest = rows.reduce((n, row) => Math.max(n, row.seq), latest)
      if (next.more !== page.more || next.items.length !== page.items.length || next.items.some((item, i) => item !== page?.items[i]))
        publish({ ...next, items: next.items.sort((a, b) => a.seq - b.seq) })
    },
  }
  active.set(id, state)
  return state
}
