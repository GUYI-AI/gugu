import type PhotoSwipe from 'photoswipe'

// PhotoSwipe owns the viewport, pan bounds and zoom. Orient the displayed pixels inside
// the slide's measured rectangle so a quarter-turn also changes its pan limits.
export function bindImageRotation(pswp: PhotoSwipe) {
  pswp.on('imageSizeChange', ({ slide, content, width, height }) => {
    if (slide.data.quarterTurns === undefined) return
    const turns = Number(slide.data.quarterTurns)
    const image = content.element
    if (!image) return
    const odd = turns % 2 !== 0
    image.style.width = `${odd ? height : width}px`
    image.style.height = `${odd ? width : height}px`
    image.style.transformOrigin = '0 0'
    image.style.transform = ['', `translateY(${height}px) rotate(-90deg)`, `translate(${width}px,${height}px) rotate(180deg)`, `translateX(${width}px) rotate(90deg)`][turns]
  })
}

export function canRotateViewedImage(slide: PhotoSwipe['currSlide']): slide is NonNullable<PhotoSwipe['currSlide']> {
  return Boolean(slide?.data.sizeKnown && slide.content.state === 'loaded')
}

export function rotateViewedImage(pswp: PhotoSwipe) {
  const slide = pswp.currSlide
  if (!canRotateViewedImage(slide)) return
  slide.data.quarterTurns = (Number(slide.data.quarterTurns ?? 0) + 1) % 4
  const { width, height } = slide
  slide.width = slide.content.width = slide.data.width = height
  slide.height = slide.content.height = slide.data.height = width
  slide.calculateSize()
  slide.zoomAndPanToInitial()
  slide.currentResolution = 0
  slide.updateContentSize(true)
  slide.applyCurrentZoomPan()
}
