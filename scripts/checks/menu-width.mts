import ts from 'typescript'

/** Existing compound pickers/panels are left for the owner, not a second shared menu size. Match the individual surface. */
const pendingPanels = new Map([
  ['apps/desktop/src/session/renderer/features/sessions/composer-expert-picker.tsx', 'composer-expert-menu'],
  ['apps/desktop/src/components/settings/DevicesSection.tsx', 'devices.addServer.method.label'],
  ['apps/desktop/src/session/renderer/features/apps/panel/market-detail-devices.tsx', 'market-detail-device-picker'],
  ['apps/desktop/src/session/renderer/features/sessions/session-schedule-chip.tsx', 'session-schedule-list'],
  ['apps/desktop/src/session/renderer/features/session-history/history-time-filter.tsx', 'session-history-time-menu'],
  ['apps/desktop/src/session/renderer/features/mcp/components/mcp-session-panel-adapter.tsx', 'mcp-session-popover'],
])

export function isMenuWidthSource(path: string): boolean {
  return path.startsWith('apps/desktop/src/') && /\.[jt]sx$/.test(path)
    && !/\.(?:test|stories)\.[jt]sx$/.test(path) && path !== 'apps/desktop/src/components/ui/Menu.tsx'
}

const menuExports = new Set(['Menu', 'MenuSubmenu', 'DropdownMenuContent', 'DropdownMenuSubContent', 'ContextMenuContent', 'DropdownMenu.Content', 'ContextMenu.Content'])
const widthKeys = /^(?:(?:min|max)-?)?(?:width|inline-?size)$/i
const widthClass = /(?:^|[\s:])!?(?:(?:min-|max-)?w-|size-)[^\s]+|(?:^|[\s:])!?\[(?:(?:min|max)-)?(?:width|inline-size):/i

export function menuWidthOverrides(source: ts.SourceFile): number[] {
  const bindings = new Map<string, { family: 'menu' | 'popover'; name: string }>()
  const values = new Map<string, ts.Expression>()
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const path = statement.moduleSpecifier.text
      const family = /\/(?:Menu|dropdown-menu)$/.test(path) ? 'menu' : /\/(?:Popover|popover)$/.test(path) ? 'popover' : null
      const named = statement.importClause?.namedBindings
      if (!family || !named) continue
      if (ts.isNamespaceImport(named)) bindings.set(named.name.text, { family, name: '' })
      else for (const element of named.elements) bindings.set(element.name.text, { family, name: (element.propertyName ?? element.name).text })
    }
  }
  // Track local constant sizes, including styles provided as `style={SOME_STYLE}` or `className={cn(SIZE, …)}`.
  function record(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const)) {
      values.set(node.name.text, node.initializer)
    }
    ts.forEachChild(node, record)
  }
  record(source)

  function applies(node: ts.Node, checkWidth: (node: ts.Node) => boolean, seen = new Set<ts.Node>()): boolean {
    if (seen.has(node)) return false
    seen.add(node)
    if (checkWidth(node)) return true
    if (ts.isIdentifier(node)) {
      const value = values.get(node.text)
      if (value && applies(value, checkWidth, seen)) return true
    }
    return ts.forEachChild(node, child => applies(child, checkWidth, seen) || undefined) ?? false
  }
  const isWidthClass = (node: ts.Node) => (ts.isStringLiteralLike(node) && widthClass.test(node.text))
    || ((ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && widthClass.test(node.text))
  const isWidthStyle = (node: ts.Node) => (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
    && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && widthKeys.test(node.name.text)
  function isWidthOverride(attr: ts.JsxAttribute): boolean {
    const key = attr.name.getText(source)
    if (widthKeys.test(key)) return true
    if (!attr.initializer) return false
    if (key === 'className' || key === 'popupClassName') return applies(attr.initializer, isWidthClass)
    if (key === 'style' || key === 'popupStyle') return applies(attr.initializer, isWidthStyle)
    return false
  }
  const lines: number[] = []
  function visit(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const [base, ...members] = node.tagName.getText(source).split('.')
      const binding = bindings.get(base!)
      const name = binding && [binding.name, ...members].filter(Boolean).join('.')
      const props = node.attributes.properties.filter(ts.isJsxAttribute)
      const prop = (key: string) => props.find(attr => attr.name.getText(source) === key)
      const standardMenu = binding?.family === 'menu' && name && menuExports.has(name)
      const flag = prop('menu')?.initializer
      const menuPopover = binding?.family === 'popover' && name === 'PopoverContent' && prop('menu')
        && !(flag && ts.isJsxExpression(flag) && flag.expression?.kind === ts.SyntaxKind.FalseKeyword)
      // Custom phone long-press is a fullscreen positioning surface, not a menu box.
      const customPhoneSurface = source.fileName === 'apps/desktop/src/components/chat/PhoneMessageMenu.tsx'
        && name === 'Menu' && prop('popupClassName')?.initializer?.getText(source) === '"gg-phone-menu"'
      const exemption = pendingPanels.get(source.fileName)
      if ((standardMenu || menuPopover) && !customPhoneSurface && !(exemption && props.some(attr =>
        (attr.name.getText(source) === 'data-testid' || attr.name.getText(source) === 'aria-label') && attr.initializer?.getText(source).includes(exemption)))) {
        for (const attr of props.filter(isWidthOverride)) {
          lines.push(source.getLineAndCharacterOfPosition(attr.getStart(source)).line + 1)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return lines
}
