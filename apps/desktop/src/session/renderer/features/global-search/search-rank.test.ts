// Searching everywhere ranks by relevance: hit level first, then time decay, @me and closeness.
import { expect, it } from 'vitest'
import { hitLevel, relevance } from './search-rank'

it('the phrase as whole words is the top level; inside a longer word one below; every word apart one more below', () => {
  expect(hitLevel('the deploy is done', 'deploy')).toBe(3)
  expect(hitLevel('redeployed again', 'deploy')).toBe(2)
  expect(hitLevel('roll the release back', 'release notes')).toBe(0)
  expect(hitLevel('notes on the release', 'release notes')).toBe(1)
  expect(hitLevel('Release Notes are out', 'release notes')).toBe(3)
})

it('Chinese needs no word boundary; full-width and half-width forms match each other', () => {
  expect(hitLevel('收到，回滚脚本已经演练过', '回滚')).toBe(3)
  expect(hitLevel('ＡＰＩ 已经上线', 'api')).toBe(3)
  expect(hitLevel('apiserver 已经上线', 'api')).toBe(2)
})

it('checks whole code points around a phrase, without mistaking a surrogate for a word break', () => {
  expect(hitLevel('𠮷API', 'api')).toBe(2)
  expect(hitLevel('API𠮷', 'api')).toBe(2)
  expect(hitLevel('API🚲next', 'api')).toBe(3)
  expect(hitLevel('a𐒡', '𐒡')).toBe(2)
  expect(hitLevel('𠮷API and API', 'api')).toBe(3)
})

it('a hit the text does not show (a stored file name) still ranks, below every level that shows', () => {
  expect(hitLevel('报告.pdf', '方案')).toBe(0)
})

it('level outweighs age; at one level the newer, the @me and the closer hit come first', () => {
  const now = Date.parse('2026-12-06T00:00:00Z')
  const day = 86_400_000
  const base = { mentionsMe: false, close: false }
  const oldWhole = relevance({ ...base, text: 'the deploy is done', at: now - 90 * day }, 'deploy', now)
  const newInside = relevance({ ...base, text: 'redeployed', at: now }, 'deploy', now)
  expect(oldWhole).toBeGreaterThan(newInside)
  const fresh = relevance({ ...base, text: 'deploy', at: now - day }, 'deploy', now)
  const stale = relevance({ ...base, text: 'deploy', at: now - 30 * day }, 'deploy', now)
  expect(fresh).toBeGreaterThan(stale)
  expect(relevance({ ...base, text: 'deploy', at: now - 30 * day, mentionsMe: true }, 'deploy', now)).toBeGreaterThan(stale)
  expect(relevance({ ...base, text: 'deploy', at: now - 30 * day, close: true }, 'deploy', now)).toBeGreaterThan(stale)
})
