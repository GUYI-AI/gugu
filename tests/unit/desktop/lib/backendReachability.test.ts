import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindBackendProbe, noteBackendAnswer, subscribeBackendRecovered } from '../../../../packages/core/src/cloud/backendReachability'

const unbinds: Array<() => void> = []
afterEach(() => { for (const unbind of unbinds.splice(0)) unbind() })

describe('backend recovered = the host heartbeat failed, then was answered', () => {
  it('fires once on the failed → answered edge, never while the backend keeps answering', () => {
    unbinds.push(bindBackendProbe(() => {}))
    const recovered = vi.fn()
    unbinds.push(subscribeBackendRecovered(recovered))
    noteBackendAnswer(true)
    expect(recovered).not.toHaveBeenCalled()
    noteBackendAnswer(false)
    noteBackendAnswer(false)
    noteBackendAnswer(true)
    noteBackendAnswer(true)
    expect(recovered).toHaveBeenCalledOnce()
  })

  it('a new account starts from "answering": the last account\'s outage does not fire for it', () => {
    const unbind = bindBackendProbe(() => {})
    noteBackendAnswer(false)
    unbind()
    unbinds.push(bindBackendProbe(() => {}))
    const recovered = vi.fn()
    unbinds.push(subscribeBackendRecovered(recovered))
    noteBackendAnswer(true)
    expect(recovered).not.toHaveBeenCalled()
  })
})

