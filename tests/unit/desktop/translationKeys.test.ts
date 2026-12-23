import { globSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { remoteFailureKind, type RemoteFailureKind } from '@gugu/session-core/session-record/contract'
import zhMain from '@/i18n/locales/zh-CN/main'
import enMain from '@/i18n/locales/en-US/main'
import { i18n } from '@/i18n/runtime'
import '@/components/session-watch/session-flow-catalog'
import '@/components/session-watch/create-controls-catalog'
import '@/mobile/chat/room-composer-catalog'
import '@/session/renderer/features/live-window/desktop-labels'
import '../../../apps/desktop/edition-team/ui/catalog'
import { registerSessionLocaleResources } from '@/session/renderer/localization/locale-store'

// Use the shipped resources, not a generated key manifest. Disable fallback: either locale can be missing a leaf.
const catalogs = import.meta.glob('../../../apps/desktop/src/i18n/locales/*/*.ts', { eager: true, import: 'default' })
for (const [file, catalog] of Object.entries(catalogs)) {
  const [language, namespace] = file.slice(0, -3).split('/').slice(-2)
  i18n.addResourceBundle(language!, namespace!, catalog)
}
registerSessionLocaleResources()

const literal = (node?: ts.Node) => node && ts.isStringLiteralLike(node) ? node.text : undefined
function option(node: ts.Node | undefined, name: string) {
  if (!node || !ts.isObjectLiteralExpression(node)) return
  const prop = node.properties.find(p => p.name?.getText() === name)
  return prop && ts.isPropertyAssignment(prop) ? literal(prop.initializer) : undefined
}

type Binding = { ns: string; prefix?: string }
function binding(node: ts.VariableDeclaration): [string, Binding] | undefined {
  const value = node.initializer
  if (!value) return
  const call = ts.isPropertyAccessExpression(value) && value.name.text === 't' ? value.expression : value
  if (!ts.isCallExpression(call) || call.expression.getText() !== 'useTranslation') return
  const [first, options] = call.arguments
  const ns = first ? literal(ts.isArrayLiteralExpression(first) ? first.elements[0] : first) : 'common'
  if (!ns) return
  const { name } = node
  const id = ts.isObjectBindingPattern(name)
    ? name.elements.find(item => (item.propertyName ?? item.name).getText() === 't')?.name.getText()
    : call !== value ? name.getText() : undefined
  if (id) return [id, { ns, prefix: option(options, 'keyPrefix') }]
}

// Only statically bound literals. A template with substitutions, or a translator passed in as a prop,
// needs the caller's possible values; treating the expression text as a key would reject valid copy.
function missing(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const errors: string[] = []
  const root = new Map<string, Binding>([
    ['i18n.t', { ns: 'common' }], ['sessionFlowText', { ns: 'mobileTaskFlow' }], ['translateSessionMessage', { ns: 'session' }],
  ])
  function visit(node: ts.Node, scope: Map<string, Binding>) {
    if (ts.isBlock(node) || ts.isFunctionLike(node)) scope = new Map(scope)
    if (ts.isFunctionLike(node)) for (const param of node.parameters) scope.delete(param.name.getText())
    if (ts.isVariableDeclaration(node)) {
      const pair = binding(node)
      if (pair) scope.set(...pair)
      else if (ts.isIdentifier(node.name)) scope.delete(node.name.text)
    }
    if (ts.isCallExpression(node)) {
      const entry = scope.get(node.expression.getText())
      const key = literal(node.arguments[0])
      if (key && entry) {
        const ns = option(node.arguments[1], 'ns') ?? entry.ns
        const name = entry.prefix ? entry.prefix + '.' + key : key
        for (const lng of ['zh-CN', 'en-US']) {
          if (!i18n.exists(name, { ns, lng, fallbackLng: false, count: 2 })) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart())
            errors.push(`${file}:${line + 1} ${lng} ${ns}:${name}`)
          }
        }
      }
    }
    ts.forEachChild(node, child => visit(child, scope))
  }
  visit(source, root)
  return errors
}

it('checks direct translations and hook aliases against both catalogs', () => {
  const errors: string[] = []
  for (const file of globSync('apps/desktop/src/**/*.{ts,tsx}')) {
    if (/\.test\.|\.spec\.|\.stories\.|[/\\]tests[/\\]/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    if (/\b(useTranslation|i18n\.t|sessionFlowText|translateSessionMessage)\(/.test(text)) errors.push(...missing(file, text))
  }
  expect(errors).toEqual([])
})

it('recognizes a renamed hook without mistaking dynamic keys or other scopes for missing copy', () => {
  const example = `{ const { t: say } = useTranslation('mobileTaskFlow')
    say('pendingCreation'); say(key); say('missingExample')
    function other(say) { say('notTranslation') }
  }`
  expect(missing('example.tsx', example)).toEqual(['zh-CN', 'en-US'].map(lng => `example.tsx:2 ${lng} mobileTaskFlow:missingExample`))
})

it('covers the mobile creation and group start failure codes in both locales', () => {
  for (const catalog of [zhMain, enMain]) {
    const failures: Record<RemoteFailureKind, string> = catalog.agentWatch.create.failure
    for (const code of ['harness_install_failed', 'harness_runtime_missing', 'ssh_sign_in_required', 'server_outdated']) {
      expect.soft(failures[remoteFailureKind(code)], code).toBeTruthy()
    }
  }
})
