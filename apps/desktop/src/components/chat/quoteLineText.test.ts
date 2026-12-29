import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import { quoteLineText } from './quoteLineText'

const t = ((key: string) => key) as unknown as TFunction<'messaging'>

describe('quoteLineText', () => {
  it('names a quoted message whose words were not read here, and says gone only of one that is', () => {
    expect(quoteLineText(t, { id: 'm', content: '', unloaded: true }).text).toBe('quoteLine.unloaded')
    expect(quoteLineText(t, { id: 'm', content: '', unloaded: true, gone: true }).text).toBe('quoteLine.gone')
    expect(quoteLineText(t, { id: 'm', content: 'still here', gone: true }).text).toBe('quoteLine.gone')
    expect(quoteLineText(t, { id: 'm', content: '' }).text).toBe('quoteLine.gone')
    expect(quoteLineText(t, { id: 'm', content: '**read** later', unloaded: true }).text).toBe('read later')
  })
})
