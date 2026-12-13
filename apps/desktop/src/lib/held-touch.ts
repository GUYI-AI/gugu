/** Touch identifiers are independent of pointer IDs. Without a touchstart, only the last lift is certain. */
export function stillHolding(event: TouchEvent, id: number | undefined): boolean {
  if (id === undefined) return event.targetTouches?.length > 0
  return !Array.from(event.changedTouches).some(touch => touch.identifier === id)
}
