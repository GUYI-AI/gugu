import { useEffect, useRef, useState } from 'react'
import { block, errorText, isMessage, type Data, type Port, type Target, type Task } from './batch'

const key = (epoch: number, task: Task, x: Target) => JSON.stringify([epoch, task, x.id, x.device, x.engine, x.name])

// Only the current task's snapshots are kept. Don't re-fetch a completed target on every checkbox change.
export function useBatchData(port: Port, task: Task, selected: Target[], epoch: number) {
  const [held, setHeld] = useState<Record<string, Data>>({})
  const wanted = selected.filter((x) => !block(task, x) && !isMessage(task))
  const signature = JSON.stringify(wanted)
  const complete = useRef(new Set<string>())
  useEffect(() => {
    complete.current.clear()
    setHeld({})
  }, [epoch, task, port])
  useEffect(() => {
    let closed = false
    const queue = (JSON.parse(signature) as Target[])
      .map((x) => ({ x, k: key(epoch, task, x) }))
      .filter(({ k }) => !complete.current.has(k))
    async function worker() {
      while (!closed && port.current()) {
        const next = queue.shift()
        if (!next) return
        let data: Data
        try {
          data = await port.read(task, next.x)
        } catch (e) {
          data = { error: errorText(e) }
        }
        if (!closed) {
          complete.current.add(next.k)
          setHeld((prev) => ({ ...prev, [next.k]: data }))
        }
      }
    }
    for (let i = 0; i < 3; i++) void worker()
    return () => {
      closed = true
    }
  }, [signature, port, task, epoch])
  const data: Record<string, Data> = {}
  for (const x of wanted) if (held[key(epoch, task, x)]) data[x.id] = held[key(epoch, task, x)]
  return { data, loading: wanted.some((x) => !data[x.id]) }
}
