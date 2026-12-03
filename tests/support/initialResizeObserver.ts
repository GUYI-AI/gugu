/**
 * A ResizeObserver that, like a browser, delivers each observed target's first notification after the commit (here: a
 * microtask, which `act` flushes). The setup's no-op observer never calls back, so code that measures only in the
 * observer callback (the running strip) never fits under it.
 */
export class InitialResizeObserver implements ResizeObserver {
  private readonly targets = new Set<Element>()
  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(target: Element): void {
    if (this.targets.has(target)) return
    this.targets.add(target)
    queueMicrotask(() => {
      if (!this.targets.has(target)) return
      const contentRect = new DOMRectReadOnly(0, 0, target.clientWidth, target.clientHeight)
      const bounds = target.getBoundingClientRect()
      const contentSize = { inlineSize: contentRect.width, blockSize: contentRect.height }
      const borderSize = { inlineSize: bounds.width, blockSize: bounds.height }
      const dpr = target.ownerDocument.defaultView?.devicePixelRatio ?? 1
      this.callback([{
        target, contentRect,
        contentBoxSize: [contentSize],
        borderBoxSize: [borderSize],
        devicePixelContentBoxSize: [{
          inlineSize: Math.round(contentSize.inlineSize * dpr),
          blockSize: Math.round(contentSize.blockSize * dpr),
        }],
      }], this)
    })
  }

  unobserve(target: Element): void { this.targets.delete(target) }
  disconnect(): void { this.targets.clear() }
}
