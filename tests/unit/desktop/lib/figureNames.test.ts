// @vitest-environment node
// The delivery envelope also loads where there is no document (host and chat-state tests).
import { expect, it } from 'vitest'
import { readDeliveryEnvelope } from '../../../../packages/core/src/local/agent/deliveryEnvelope'
import { nameFigures } from '../../../../packages/core/src/shared/markdownFences'

const fence = String.fromCharCode(96).repeat(3)

it('names drawing blocks where they stand, keeping the words around them, before a preview joins the lines', () => {
  expect(nameFigures(`see\n${fence}html-render height=80\n<b data-x="${fence}"></b><template>T</template>\n${fence}\nabove`, '[Chart]')).toBe('see\n[Chart]\nabove')
  expect(nameFigures(`> ${fence}html-render\n> <span hidden>H</span>\n> ${fence}`, '[Chart]')).toBe('> [Chart]')
  expect(nameFigures(`- ${fence}svg\n  <svg/>\n  ${fence}\r\nafter`, 'x')).toBe('- x\nafter')
  expect(nameFigures(`${fence}mermaid\na\n${fence}\n${fence}ts\nb\n${fence}`, 'x')).toBe(`x\n${fence}ts\nb\n${fence}`)
  expect(nameFigures(`${fence}ts\nhtml-render\n${fence}`, '[Chart]')).toBe(`${fence}ts\nhtml-render\n${fence}`)
})

it('loads with the envelope reader where there is no document', () => {
  expect(typeof document).toBe('undefined')
  expect(readDeliveryEnvelope('plain')).toBeNull()
})
