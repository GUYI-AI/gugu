// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { claimHoverOwner, readHoverOwner, setHoverOwner } from '@/components/chat/hover-owner'

function element([x, y, width, height]: readonly [number, number, number, number]) {
  const node = document.createElement('div')
  node.getBoundingClientRect = () => new DOMRect(x, y, width, height)
  return node
}

afterEach(() => setHoverOwner(null))

it.each([
  { row: [0, 0, 100, 40], popup: [50, 50, 40, 20], next: [0, 40, 100, 20], fromY: 42, toY: 55 },
  { row: [0, 70, 100, 30], popup: [50, 30, 40, 30], next: [0, 40, 100, 30], fromY: 65, toY: 50 },
] as const)('keeps a diagonal toward the popup and yields a straight move to another row', ({ row, popup, next, fromY, toY }) => {
  const owner = Symbol('owner')
  const neighbor = Symbol('neighbor')
  const elements = { trigger: element(row), popup: element(popup) }
  const nextElements = { trigger: element(next), popup: null }

  claimHoverOwner(owner, false, elements, { x: 30, y: fromY })
  expect(claimHoverOwner(neighbor, false, nextElements, { x: 45, y: toY })).toBe(false)
  expect(readHoverOwner()?.id).toBe(owner)

  setHoverOwner(null)
  claimHoverOwner(owner, false, elements, { x: 45, y: fromY })
  expect(claimHoverOwner(neighbor, false, nextElements, { x: 45, y: toY })).toBe(true)
  expect(readHoverOwner()?.id).toBe(neighbor)
})
