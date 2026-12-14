/* Same measurement code in control and candidate. Never reads/prints account data or message contents. */
(() => {
  const notes = { viewport: [innerWidth, innerHeight], timeOrigin: performance.timeOrigin }
  const get = () => ({
    ...notes,
    bundled: document.documentElement.hasAttribute('data-u19-font-review'),
    paints: performance.getEntriesByType('paint').map(({ name, startTime }) => [name, startTime]),
    fontRequests: performance.getEntriesByType('resource')
      .filter(({ name }) => /\/gugu-hans-(common|rare|extended)\.woff2$/.test(name))
      .map(({ name, responseEnd, duration, decodedBodySize }) => ({
        shard: name.endsWith('common.woff2') ? 'common' : 'rare', responseEnd, duration, decodedBodySize,
      })),
  })
  window.__U19_REVIEW_METRICS__ = get
  const observer = new MutationObserver(findRow)
  let frame = 0
  function findRow() {
    if (frame || notes.inboxVisible !== undefined) return
    const row = document.querySelector(
      '[data-phone-root-list="chats"] [data-chat-row] .gg-list-row-title, [data-chat-row] .gg-list-row-title',
    )
    if (!row || !row.getClientRects().length) return
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        // A UI-derived marker: two frames after the first mounted, visible inbox row.
        notes.inboxVisible = performance.now()
        observer.disconnect()
      })
    })
  }
  observer.observe(document.body, { subtree: true, childList: true })
  findRow()
  // Empty-account or standalone task pages are not valid inbox specimens.
  setTimeout(() => observer.disconnect(), 30000)
})()
