import { expect, it } from 'vitest'
import { nameFigures } from '../../../../packages/session-shared/src/markdown/figure-names'

const fence = String.fromCharCode(96).repeat(3)

it('names drawing blocks where they stand, keeping the words around them, before a preview joins the lines', () => {
  expect(nameFigures(`see\n${fence}html-render height=80\n<b data-x="${fence}"></b><template>T</template>\n${fence}\nabove`, '[Chart]')).toBe('see\n[Chart]\nabove')
  expect(nameFigures(`> ${fence}html-render\n> <span hidden>H</span>\n> ${fence}`, '[Chart]')).toBe('> [Chart]')
  expect(nameFigures(`${fence}ts\nhtml-render\n${fence}`, '[Chart]')).toBe(`${fence}ts\nhtml-render\n${fence}`)
})
