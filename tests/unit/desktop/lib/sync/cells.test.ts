// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cacheFate } from '../../../../../apps/desktop/src/lib/sync/access'
import { createCellTable, type CellTable, type Change } from '../../../../../apps/desktop/src/lib/sync/cells'
import { isListed, lineOf, readTo, type Conversation } from '../../../../../apps/desktop/src/lib/sync/conversation'
import { readMyList } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import { doubtOf, readHeadEvent, readUserEvent } from '../../../../../apps/desktop/src/lib/sync/listEvents'
import { createServer, ME, type Sent } from './server'

type Server = ReturnType<typeof createServer>
const CHATS = ['dm1', 'dm2', 'g1', 'g1/a', 'g1/b', 'g2', 'g2/a', 'g2/other']
const HEADS = ['g1', 'g2'].map(id => `chat:${id}:head`)

/** A fixed sequence for each seed, so a failure names the run that shows it. */
function random(seed: number) {
  let state = seed * 2654435761 >>> 0
  const next = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
  const below = (n: number) => Math.floor(next() * n)
  const shuffle = <T>(items: readonly T[]): T[] => { const out = [...items]; for (let i = out.length - 1; i > 0; i--) { const j = below(i + 1); [out[i], out[j]] = [out[j]!, out[i]!] } return out }
  return { next, below, pick: <T>(items: readonly T[]): T => items[below(items.length)]!, shuffle }
}
type Random = ReturnType<typeof random>

function world(): Server {
  const server = createServer()
  server.add('dm1', 'dm'); server.add('dm2', 'dm'); server.add('g1', 'group'); server.add('g2', 'group')
  server.add('g1/a', 'topic', 'g1'); server.add('g1/b', 'topic', 'g1'); server.add('g2/a', 'topic', 'g2')
  // A topic of a group of mine that I am not in: its messages reach me on the group's head all the same.
  server.add('g2/other', 'topic', 'g2', false)
  return server
}
const changesOf = (sent: Sent): Change[] => sent.channel.startsWith('user:') ? readUserEvent(sent.event, sent.payload, ME).changes
  : readHeadEvent(sent.channel.split(':')[1]!, sent.event, sent.payload, ME).changes
const ask = (server: Server, table: CellTable, asked: readonly string[] | null) => {
  const sent = table.send(), { rows } = readMyList(server.myList(asked))
  return (): Change => ({ kind: 'read', asked, rows, sent })
}
const stand = (table: CellTable) => table.write([`user:${ME}`, ...HEADS].map(channel => ({ kind: 'stood', channel })))
/** Reads what the table says it owes until it owes nothing. */
function settle(server: Server, table: CellTable): number {
  for (let reads = 0; reads < 6; reads += 1) {
    const owed = table.owed()
    if (owed !== 'all' && owed.length === 0) return reads
    table.write([ask(server, table, owed === 'all' ? null : owed)()])
  }
  throw new Error('the table never settles')
}

/** Not latest_seq: it also counts whispers between others, which reach nobody's row but with the next read. */
const shown = (c: Conversation) => {
  const { preview, first_unread, calls, first_call, latest_call } = lineOf(c)
  return {
    id: c.id, name: c.chat?.value.name, preview: preview?.id ?? null, first_unread, calls, first_call, latest_call: latest_call?.id ?? null,
    pinned: c.seat.is_pinned?.value, level: c.seat.notification_level?.value, read: c.seat.read?.value.seq,
  }
}
/** Read part way, a row without calls keeps the position it had: still unread is all that is known, and all it shows. */
const dotted = (rows: ReturnType<typeof list>) => rows.map(row => ({ ...row, first_unread: row.first_unread !== null }))
const list = (table: CellTable) => table.listed().map(shown).sort((a, b) => a.id < b.id ? -1 : 1)
/** The server's own answer, drawn through a table that has seen nothing else. */
const truth = (server: Server) => {
  const table = createCellTable(ME)
  table.write([ask(server, table, null)()])
  return list(table)
}
function readyTable(server: Server): CellTable {
  const table = createCellTable(ME)
  stand(table)
  settle(server, table)
  return table
}

/** Messages, whole reads, settings and names: everything whose value comes with its event. */
const carried = (server: Server, r: Random): Sent[] => {
  const id = r.pick(CHATS), n = r.below(10)
  if (n < 6) return server.message(id, r.next() < 0.25 ? ME : 'other', r.next() < 0.4, id.startsWith('g') && r.next() < 0.2)
  if (n === 6) return server.read(id, server.chats.get(id)!.messages.length)
  if (n === 7) return server.settings(id, { pinned: r.next() < 0.5 })
  if (n === 8) return server.settings(id, { level: r.pick(['all', 'important', 'none']) })
  return server.rename(id, `name-${r.below(1000)}`)
}
/** Also those that leave something to read, or change what is in my list. */
const anything = (server: Server, r: Random): Sent[] => {
  if (r.next() < 0.7) return carried(server, r)
  const id = r.pick(CHATS), chat = server.chats.get(id)!
  switch (r.below(7)) {
    case 0: return server.read(id, r.below(chat.messages.length + 1))
    case 1: return server.remove(id, r.below(chat.messages.length + 1))
    case 2: return server.leave(id, r.pick(['left', 'removed']))
    case 3: return server.join(id, r.next() < 0.5)
    case 4: return r.next() < 0.3 ? server.close(id) : []
    case 5: return r.next() < 0.2 ? server.archive(id) : []
    default: return []
  }
}

describe('the table: reads and pushes in any order', () => {
  it('events alone, shuffled and repeated, with a read answered late among them: the server\'s rows, nothing left to read', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server), writes: Array<() => Change[]> = []
      for (let i = 0; i < 25; i += 1) {
        for (const sent of carried(server, r)) {
          const changes = changesOf(sent)
          // A head's own number finds lost events, and would call a shuffled one lost; that is tested below.
          writes.push(() => changes.filter(change => change.kind !== 'head'))
          if (r.next() < 0.3) writes.push(writes.at(-1)!)
        }
        if (r.next() < 0.1) { const answer = ask(server, table, r.next() < 0.5 ? null : CHATS); writes.push(() => [answer()]) }
      }
      for (const write of r.shuffle(writes)) table.write(write())
      expect(list(table), `seed ${seed}`).toEqual(truth(server))
      expect(table.owed(), `seed ${seed}`).toEqual([])
    }
  })

  it('any action, events in their channels\' order, reads answered late: once it owes nothing it is the server\'s list', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server)
      const channels = new Map<string, Sent[]>(), answers: Array<() => Change> = []
      const deliver = () => {
        if (answers.length && r.next() < 0.3) { table.write([answers.splice(r.below(answers.length), 1)[0]!()]); return }
        const waiting = [...channels.values()].filter(queue => queue.length)
        if (waiting.length) { const sent = r.pick(waiting).shift()!; table.write(changesOf(sent)); if (r.next() < 0.1) table.write(changesOf(sent)) }
      }
      for (let i = 0; i < 40; i += 1) {
        for (const sent of anything(server, r)) channels.set(sent.channel, [...channels.get(sent.channel) ?? [], sent])
        const owed = table.owed()
        if (r.next() < 0.15) answers.push(ask(server, table, owed !== 'all' && owed.length ? owed : null))
        for (let k = r.below(3); k > 0; k -= 1) deliver()
      }
      while (answers.length || [...channels.values()].some(queue => queue.length)) deliver()
      settle(server, table)
      expect(dotted(list(table)), `seed ${seed}`).toEqual(dotted(truth(server)))
    }
  })

  it('a channel that dropped, with its events lost: old cells, then the server\'s list after one read', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server)
      const lost = r.next() < 0.5 ? null : r.pick(HEADS)
      const dropped = lost ? [lost] : [`user:${ME}`, ...HEADS]
      table.write(dropped.map(channel => ({ kind: 'dropped', channel })))
      for (let i = 0; i < 15; i += 1) for (const sent of anything(server, r)) if (!dropped.includes(sent.channel)) table.write(changesOf(sent))
      // Nothing is read over a channel that is down.
      if (lost) expect(table.owed() === 'all', `seed ${seed}`).toBe(false)
      else expect(table.owed(), `seed ${seed}`).toEqual([])
      table.write(dropped.map(channel => ({ kind: 'stood', channel })))
      if (!lost) expect(table.owed(), `seed ${seed}`).toBe('all')
      else if (server.inList(server.chats.get(lost.split(':')[1]!)!)) {
        const owed = table.owed()
        expect(owed === 'all' ? owed : owed.filter(id => !id.startsWith(lost.split(':')[1]!) && table.isCurrent(id)), `seed ${seed}`).toEqual([])
      }
      expect(settle(server, table), `seed ${seed}`).toBeLessThanOrEqual(1)
      expect(dotted(list(table)), `seed ${seed}`).toEqual(dotted(truth(server)))
    }
  })

  it('a lost head event is found by the next one, and its group alone is read', () => {
    const server = world(), table = readyTable(server)
    server.message('g1/a', 'other', true)
    table.write(changesOf(server.message('g1', 'other', false)[0]!))
    expect(table.owed()).toEqual(expect.arrayContaining(['g1', 'g1/a', 'g1/b']))
    expect(table.owed()).toHaveLength(3)
    expect(settle(server, table)).toBe(1)
    expect(list(table)).toEqual(truth(server))
  })

  it('never shows an older last message than it did, whatever arrives', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server), writes: Change[][] = []
      for (let i = 0; i < 25; i += 1) {
        writes.push(...carried(server, r).map(changesOf))
        if (r.next() < 0.2) writes.push([ask(server, table, null)()])
      }
      const before = new Map<string, number>()
      for (const write of r.shuffle(writes)) {
        table.write(write)
        for (const c of table.listed()) {
          const seq = lineOf(c).preview?.seq ?? 0
          expect(seq, `seed ${seed}`).toBeGreaterThanOrEqual(before.get(c.id) ?? 0)
          before.set(c.id, seq)
        }
      }
    }
  })

  it('a long unread run is the same as a short one', () => {
    const server = world(), table = readyTable(server)
    for (let i = 0; i < 300; i += 1) table.write(changesOf(server.message(i % 3 ? 'g1' : 'dm1', 'other', i % 5 === 0)[0]!))
    expect(list(table)).toEqual(truth(server))
    expect(Math.max(...table.all().map(c => c.tail.length))).toBeLessThanOrEqual(64)
    expect(table.owed()).toEqual([])
  })
})

describe('read part way, from another device', () => {
  const partWay = (calls: boolean) => {
    const server = world(), table = readyTable(server)
    for (let i = 0; i < 3; i += 1) server.message('g1', 'other', calls)
    table.write([ask(server, table, null)()])
    table.write(changesOf(server.read('g1', 2)[0]!))
    return { server, table }
  }
  it('without calls it stays unread and nothing is read', () => {
    const { table } = partWay(false)
    expect(lineOf(table.get('g1')!).first_unread).not.toBeNull()
    expect(table.owed()).toEqual([])
  })
  it('with calls only the server knows how many are left: one read of that row', () => {
    const { server, table } = partWay(true)
    expect(table.owed()).toEqual(['g1'])
    expect(settle(server, table)).toBe(1)
    expect(lineOf(table.get('g1')!).calls).toBe(1)
  })
})

describe('a read of the list answered late, after I have read further', () => {
  const calls = (table: CellTable) => lineOf(table.get('g1')!).calls
  /** `n` messages call me; I see them one by one, and the list is read when the server has only the first of my reads. */
  function late(n: number, last: number) {
    const server = world(), table = readyTable(server), seen: number[] = []
    table.subscribe(() => seen.push(calls(table)))
    for (let i = 0; i < n; i += 1) table.write(changesOf(server.message('g1', 'other', true)[0]!))
    table.write([{ kind: 'read-here', id: 'g1', seq: 1 }])
    const first = changesOf(server.read('g1', 1)[0]!), answer = ask(server, table, ['g1'])
    table.write([{ kind: 'read-here', id: 'g1', seq: last }])
    const second = changesOf(server.read('g1', last)[0]!)
    return { server, table, seen, first, second, answer }
  }
  it.each([[2, 2, 0], [3, 2, 1]])('of %i calls, %i read: the answer as of one read does not bring back what I read since', (n, last, left) => {
    for (const order of ['echoed', 'before the echo'] as const) {
      const { server, table, seen, first, second, answer } = late(n, last)
      table.write(first)
      if (order === 'echoed') table.write(second)
      expect(calls(table), order).toBe(left)
      const from = seen.length
      table.write([answer()])
      if (order !== 'echoed') table.write(second)
      settle(server, table)
      expect(seen.slice(from).every(value => value === left), `${order}: ${seen.slice(from).join()}`).toBe(true)
      expect(list(table), order).toEqual(truth(server))
    }
  })

  it('read part way while away, the row bringing calls nobody told me of: never more than are left, then one read', () => {
    const server = world(), table = readyTable(server)
    for (let i = 0; i < 3; i += 1) table.write(changesOf(server.message('g1', 'other', true)[0]!))
    table.write([`user:${ME}`, ...HEADS].map(channel => ({ kind: 'dropped', channel })))
    table.write([{ kind: 'read-here', id: 'g1', seq: 3 }])
    server.message('g1', 'other', true)
    stand(table)
    const seen: number[] = []
    table.subscribe(() => seen.push(calls(table)))
    expect(settle(server, table)).toBe(1)
    expect(table.owed(), 'not asked again before the server knows how far I read').toEqual([])
    table.write(changesOf(server.read('g1', 3)[0]!))
    expect(table.owed()).toEqual(['g1'])
    expect(settle(server, table)).toBe(1)
    expect(calls(table)).toBe(1)
    expect(Math.max(...seen)).toBeLessThanOrEqual(1)
  })
  it('away, reading what I have while more calls come: the row that brings them never counts what I read, and none is lost', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server)
      for (let i = r.below(6); i > 0; i -= 1) table.write(changesOf(server.message('g1', 'other', r.next() < 0.7)[0]!))
      table.write([`user:${ME}`, ...HEADS].map(channel => ({ kind: 'dropped', channel })))
      const here = lineOf(table.get('g1')!).latest_seq
      for (let i = r.below(5); i > 0; i -= 1) server.message('g1', 'other', r.next() < 0.7)
      table.write([{ kind: 'read-here', id: 'g1', seq: r.below(here + 1) }])
      const before = calls(table), read = readTo(table.get('g1')!)
      const left = server.chats.get('g1')!.messages.filter(m => m.call && m.seq > read).length
      stand(table)
      // The row comes before the server has my read, then the word that it has.
      expect(settle(server, table), `seed ${seed}`).toBe(1)
      expect(calls(table), `seed ${seed}`).toBeLessThanOrEqual(Math.max(before, left))
      expect(calls(table) > 0 || left === 0, `seed ${seed}: a call it names is not hidden meanwhile`).toBe(true)
      if (read === here && left === 0) expect(calls(table), `seed ${seed}: read to the end, and no later call`).toBe(0)
      for (const sent of server.read('g1', read)) table.write(changesOf(sent))
      expect(settle(server, table), `seed ${seed}`).toBeLessThanOrEqual(1)
      expect(dotted(list(table)), `seed ${seed}`).toEqual(dotted(truth(server)))
    }
  })
  it('a read of the list never counts more than it did, but for messages it is the first to bring', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const r = random(seed), server = world(), table = readyTable(server)
      const events: Sent[] = [], answers: Array<() => Change> = []
      const left = () => server.chats.get('g1')!.messages.filter(m => m.call && m.seq > readTo(table.get('g1')!)).length
      for (let i = 0; i < 40; i += 1) {
        const n = r.next(), all = server.chats.get('g1')!.messages.length
        if (n < 0.35) events.push(...server.message('g1', 'other', true))
        else if (n < 0.55) {
          // What is drawn can be seen: no further than the last message that arrived here.
          const seen = readTo(table.get('g1')!) + r.below(lineOf(table.get('g1')!).latest_seq - readTo(table.get('g1')!) + 1)
          table.write([{ kind: 'read-here', id: 'g1', seq: seen }])
        } else if (n < 0.7) events.push(...server.read('g1', Math.min(all, readTo(table.get('g1')!))))
        else if (n < 0.8) answers.push(ask(server, table, ['g1']))
        else if (answers.length) {
          const before = calls(table)
          table.write([answers.splice(r.below(answers.length), 1)[0]!()])
          expect(calls(table), `seed ${seed}`).toBeLessThanOrEqual(Math.max(before, left()))
        } else if (events.length) table.write(changesOf(events.shift()!))
      }
      for (const sent of [...events, ...server.read('g1', readTo(table.get('g1')!))]) table.write(changesOf(sent))
      for (const answer of answers) table.write([answer()])
      settle(server, table)
      expect(dotted(list(table)), `seed ${seed}`).toEqual(dotted(truth(server)))
    }
  })
})

describe('not in my list', () => {
  it('a topic I have no seat in is never read, whatever happens in it', () => {
    const server = world(), table = readyTable(server)
    for (const sent of [...server.message('g2/other', 'other', true), ...server.remove('g2/other', 0), ...server.rename('g2/other', 'x')]) table.write(changesOf(sent))
    expect(table.owed()).toEqual([])
    expect(table.listed().some(c => c.id === 'g2/other')).toBe(false)
  })
  it('what happened to it before the row that lists it arrives is not lost', () => {
    const server = world(), table = readyTable(server), joined = changesOf(server.join('g2/other')[0]!)
    for (const sent of [...server.message('g2/other', 'other', true), ...server.message('g2/other', 'other', false), ...server.remove('g2/other', 1)]) table.write(changesOf(sent))
    table.write(joined)
    settle(server, table)
    expect(list(table)).toEqual(truth(server))
  })
  it('a leave that arrives after a read that has me back does not take it out again', () => {
    const server = world(), table = readyTable(server), left = changesOf(server.leave('g2', 'left')[0]!)
    server.join('g2')
    table.write([ask(server, table, null)()])
    table.write(left)
    expect(isListed(table.get('g2'))).toBe(true)
  })
  it('a read that missed it does not outweigh the event that lists it', () => {
    const server = world(), table = readyTable(server), without = ask(server, table, null)
    const joined = changesOf(server.join('g2/other')[0]!)
    table.write([ask(server, table, null)()])
    table.write([without()])
    table.write(joined)
    expect(isListed(table.get('g2/other'))).toBe(true)
  })
  it('joining: a row that came is not read; one left out, or refused, is read once', () => {
    const server = world(), table = readyTable(server)
    table.write(changesOf(server.join('g2/other')[0]!))
    expect(table.owed()).toEqual([])
    for (const again of [() => changesOf(server.join('g2/other', true)[0]!), () => { server.join('g2/other'); return [doubtOf({ topic_id: 'g2/other' }, 'g2')!] }]) {
      table.write(changesOf(server.leave('g2/other', 'left')[0]!))
      table.write(again())
      expect(table.owed()).toContain('g2/other')
      expect(settle(server, table)).toBe(1)
      expect(list(table)).toEqual(truth(server))
    }
  })
})

describe('announced once, by a push only', () => {
  const message = (server: Server, id = 'dm1') => changesOf(server.message(id, 'other', true)[0]!)
  it('the same push twice rings once; a read never rings', () => {
    const server = world(), table = readyTable(server), push = message(server)
    expect(table.write(push)).toHaveLength(1)
    expect(table.write(push)).toHaveLength(0)
    message(server)
    expect(table.write([ask(server, table, null)()])).toHaveLength(0)
  })
  it('pictures sent together: each is announced (one banner for the send is the alerts\' claim)', () => {
    const server = world(), table = createCellTable(ME)
    stand(table); settle(server, table)
    const rings = ['s1', 's1', 's2', null, null].map((group) => {
      const said = server.message('g1', 'ann', false).flatMap(changesOf)
      return table.write(said.map(change => change.kind === 'message' ? { ...change, message: { ...change.message, send_group_id: group } } : change)).length
    })
    expect(rings).toEqual([1, 1, 1, 1, 1])
  })

  it('the same push after a restart rings no more: what was announced goes to disk with the cell', () => {
    const server = world(), first = readyTable(server), push = message(server)
    expect(first.write(push)).toHaveLength(1)
    const table = createCellTable(ME)
    table.restore(JSON.parse(JSON.stringify(first.all())) as Conversation[])
    expect(table.write(push)).toHaveLength(0)
  })

  it('one already read elsewhere when its push comes is announced once, however often it is said', () => {
    const server = world(), table = readyTable(server), push = message(server, 'g1')
    const seq = push.flatMap(change => change.kind === 'message' ? [change.message.seq] : [])[0]!
    table.write([{ kind: 'read-here', id: 'g1', seq }])
    expect(table.write(push)).toHaveLength(1)
    expect(table.write(push)).toHaveLength(0)
  })

  it('files sent at once that call me count as one call, as the server counts them', () => {
    const server = world(), table = createCellTable(ME)
    stand(table); settle(server, table)
    const calls = () => lineOf(table.get('g1')!).calls, before = calls()
    const send = (group: string | null, files: number) => {
      for (let i = 0; i < files; i += 1) {
        const said = server.message('g1', 'ann', true).flatMap(changesOf)
        table.write(said.map(change => change.kind === 'message' ? { ...change, message: { ...change.message, send_group_id: group } } : change))
      }
    }
    send('s1', 6)
    expect(calls()).toBe(before + 1)
    send('s2', 5)
    expect(calls()).toBe(before + 2)
    send(null, 2)
    expect(calls()).toBe(before + 4)
  })

  it('a read that brings the message first does not silence its push', () => {
    const server = world(), table = readyTable(server), push = message(server)
    table.write([ask(server, table, null)()])
    expect(table.write(push)).toHaveLength(1)
    expect(list(table)).toEqual(truth(server))
  })
})

describe('what an event says of me', () => {
  it('everyone called calls me; my own message calling everyone does not', () => {
    const server = world(), table = readyTable(server)
    for (const [sender, call] of [['other', true], [ME, false]] as const) {
      const sent = server.message('g1', sender, call)[0]!
      table.write(changesOf({ ...sent, payload: { ...sent.payload, calls: ['*'] } }))
    }
    expect(list(table)).toEqual(truth(server))
    expect(list(table).find(row => row.id === 'g1')!.calls).toBe(1)
  })
  it('my agent\'s message for me is the last one shown, unread by nobody and rung by nobody', () => {
    const server = world(), table = readyTable(server)
    const preview = { id: 'said', seq: 1, created_at: '2026-12-01T00:00:00Z', preview: 'said', content_type: 'text', sender_user_id: ME }
    expect(table.write(readUserEvent('sent', { chat_id: 'dm1', message_id: 'said', seq: 1, preview, agent_sender: { name: 'a' } }, ME).changes)).toEqual([])
    expect(list(table)[0]).toMatchObject({ id: 'dm1', preview: 'said', first_unread: null, calls: 0 })
  })
  it('history cleared on another device: no last message, and the next one is shown', () => {
    const server = world(), table = readyTable(server)
    for (const sent of server.message('g1', 'other', true)) table.write(changesOf(sent))
    const row = { ...server.myList(['g1']).rows[0]!, list_v: '99', calls: 0 }
    for (const key of ['preview', 'first_unread', 'first_call', 'latest_call', 'latest_call_is_preview']) delete (row as Record<string, unknown>)[key]
    table.write(readUserEvent('row', { chat_id: 'g1', list_v: '99', row }, ME).changes)
    expect(list(table).find(one => one.id === 'g1')).toMatchObject({ preview: null, first_unread: null, calls: 0 })
    for (const sent of server.message('g1', 'other', false)) table.write(changesOf(sent))
    expect(list(table).find(one => one.id === 'g1')!.preview).toBe('m1')
  })
  it('my own activity from another device: an older one after it does not undo it', () => {
    const table = readyTable(world())
    const activity = (version: number, at: string) => table.write(readUserEvent('self', { chat_id: 'dm1', kind: 'activity', value: at, version, list_v: String(version) }, ME).changes)
    activity(5, '2026-12-05T00:00:00Z'); activity(4, '2026-12-04T00:00:00Z')
    expect(table.get('dm1')!.seat.activity!.value).toEqual({ at: '2026-12-05T00:00:00Z', revision: '5' })
  })
})

describe('what stays readable', () => {
  /** Follows `ask` to its end, as the reader will. */
  function fate(server: Server, table: CellTable, id: string): boolean {
    for (let i = 0; i < 6; i += 1) {
      const next = cacheFate(table.get(id)!, table.get)
      if ('keep' in next) return next.keep
      const sent = table.send()
      if (next.ask === 'row') table.write([ask(server, table, [next.id])()])
      else if (next.ask === 'seat') table.write([{ kind: 'readable', id: next.id, value: server.isMember(next.id), sent }])
      else table.write([{ kind: 'readable', id, value: server.topics(next.id).includes(id), sent }])
    }
    throw new Error(`${id} is asked about for ever`)
  }
  const cases: Array<[string, string, (server: Server) => Sent[], boolean]> = [
    ['a closed direct chat', 'dm1', server => server.close('dm1'), true],
    ['an archived group', 'g1', server => server.archive('g1'), true],
    ['a topic archived with its group', 'g1/a', server => server.archive('g1'), true],
    ['a deleted topic', 'g1/a', server => server.archive('g1/a'), false],
    ['a topic I left, its group still mine', 'g1/a', server => server.leave('g1/a', 'left'), true],
    ['a group I left', 'g1', server => server.leave('g1', 'left'), false],
    ['a group I was removed from', 'g1', server => server.leave('g1', 'removed'), false],
    ['a topic of a group I was removed from', 'g1/a', server => server.leave('g1', 'removed'), false],
  ]
  it.each(cases)('%s: the same online, after a return and after a restart, in either order of events', (_name, id, act, keep) => {
    for (const how of ['online', 'reversed', 'returned', 'restarted'] as const) {
      const server = world()
      let table = readyTable(server)
      if (how === 'restarted') {
        const stored = JSON.parse(JSON.stringify(table.all())) as Conversation[]
        table = createCellTable(ME)
        table.restore(stored)
      }
      if (how === 'returned') table.write([{ kind: 'dropped', channel: `user:${ME}` }])
      const sent = act(server)
      if (how === 'online') for (const event of sent) table.write(changesOf(event))
      else if (how === 'reversed') {
        // Its own event first, and asked about before the group's has arrived.
        const own = sent.filter(event => event.payload.chat_id === id), others = sent.filter(event => !own.includes(event))
        for (const event of own) table.write(changesOf(event))
        expect(fate(server, table, id), how).toBe(keep)
        for (const event of others) table.write(changesOf(event))
      } else stand(table)
      settle(server, table)
      expect(isListed(table.get(id)), how).toBe(false)
      expect(fate(server, table, id), how).toBe(keep)
      expect(server.readable(id)).toBe(keep)
    }
  })
})

describe('one I just opened, around a whole read (统筹 12-12)', () => {
  /** A direct conversation opened here: the server lists it before open_dm returns, and the row is drawn after that. */
  function opening() {
    const server = world(), table = createCellTable(ME)
    table.write([ask(server, table, null)()])
    const before = ask(server, table, null) // sent before the conversation exists
    server.add('new', 'dm')
    const row = readMyList(server.myList(null)).rows.find(each => each.id === 'new')!
    table.write([{ kind: 'opened', row }])
    return { server, table, before }
  }

  it('a whole read sent before it was opened, answered after without it: the row stays', () => {
    const { table, before } = opening()
    table.write([before()])
    expect(isListed(table.get('new'))).toBe(true)
  })

  it('a whole read sent after it was opened has it: it stays', () => {
    const { server, table } = opening()
    table.write([ask(server, table, null)()])
    expect(isListed(table.get('new'))).toBe(true)
  })
})
