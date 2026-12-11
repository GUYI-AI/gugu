import ts from 'typescript'
import { expect, it } from 'vitest'
import { isMenuWidthSource, menuWidthOverrides } from '../../../scripts/checks/menu-width.mts'

const path = 'apps/desktop/src/features/fixture.tsx'
const check = (text: string, file = path) => menuWidthOverrides(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))

it('finds width classes, named inline sizes and aliases on primary, context and nested menus', () => {
  expect(check(`import { DropdownMenu as M, Menu, MenuSubmenu } from '@/components/ui/Menu'
import * as D from '@renderer/lib/ui/dropdown-menu'
import { PopoverContent } from '@/components/ui/Popover'
const SIZE = 'sm:max-w-[240px]'
const base = { inlineSize: 200, color: 'red' }
const css = { ...base, zIndex: 2 }
const tree = <>
  <M.Content className={cn('pt-2', SIZE)} />
  <Menu x={2} y={1} minWidth={180} />
  <MenuSubmenu popupStyle={css} />
  <D.DropdownMenuSubContent className="[min-inline-size:4rem]" />
  <PopoverContent menu style={{ 'max-width': 280 }} />
</>`)).toEqual([8, 9, 10, 11, 12])
})

it('does not confuse row widths, unrelated controls, or normal popover panels with menu surfaces', () => {
  expect(check(`import { DropdownMenu as M, MenuItem } from '@/components/ui/Menu'
import { PopoverContent } from '@/components/ui/Popover'
import { DropdownMenuContent } from './unrelated'
const tree = <>
  <M.Content className="p-2 min-h-8 whitespace-nowrap" style={{ maxHeight: 180 }}><MenuItem className="w-full" /></M.Content>
  <PopoverContent className="w-64" role="dialog" />
  <PopoverContent className="w-64" menu={false} />
  <DropdownMenuContent className="w-44" />
  <div className="max-w-xl" />
</>`)).toEqual([])
  expect(isMenuWidthSource(path)).toBe(true)
  expect(isMenuWidthSource('apps/desktop/src/features/menu.test.tsx')).toBe(false)
  expect(isMenuWidthSource('apps/desktop/src/components/ui/Menu.tsx')).toBe(false)
})

it('allows the already documented expert panel, not nearby future menu overrides', () => {
  const source = `import { DropdownMenu } from '@/components/ui/Menu'
const tree = <><DropdownMenu.Content data-testid="composer-expert-menu" className="w-[400px]" />
<DropdownMenu.Content className="w-44" /></>`
  expect(check(source, 'apps/desktop/src/session/renderer/features/sessions/composer-expert-picker.tsx')).toEqual([3])
  expect(check(source)).toEqual([2, 3])
})
