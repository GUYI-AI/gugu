import { posix as path } from 'node:path'
import eslint from 'eslint'

const desktop = 'apps/desktop/'
const electron = desktop + 'electron/'
const renderer = desktop + 'src/'
const isTest = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/
const tmpPath = /^\/tmp(?:\/|$)/
const asset = /\.(?:json|css|svg|html|png|webp|txt)$/i
const aliases = [
  ['@main', electron + 'session/main'],
  ['@root', electron + 'session'],
  ['@renderer', renderer + 'session/renderer'],
  ['@shared', renderer + 'session/shared'],
  ['@', renderer],
]

const messages = {
  'explicit-any': 'Explicit any.',
  'cast-any': 'Cast to any.',
  'test-tmp-path': 'Use os.tmpdir() and a unique directory in tests.',
  'renderer-main-import': 'Renderer values must not load main-process source ({{target}}).',
  'renderer-feed-config': 'Read update-feed configuration through the main process.',
}

function stringValue(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked
}

function electronTarget(node, file) {
  const name = stringValue(node)?.split('?', 1)[0]
  if (!name) return
  for (const [alias, directory] of aliases) {
    if (name === alias) return directory
    if (name.startsWith(alias + '/')) return path.join(directory, name.slice(alias.length + 1))
  }
  if (name.startsWith('./') || name.startsWith('../')) return path.join(path.dirname(file), name)
  if (name.startsWith('/' + desktop)) return path.normalize(name.slice(1))
}

function hasValueSpecifiers(node) {
  return node.specifiers.length === 0 || node.specifiers.some(specifier =>
    specifier.importKind !== 'type' && specifier.exportKind !== 'type')
}

function isRequire(callee) {
  if (callee.name === 'require') return true
  const property = callee.computed ? callee.property?.value : callee.property?.name
  return callee.object?.name === 'module' && property === 'require'
}

function relativeFile(context) {
  return path.relative(context.getCwd().replaceAll('\\', '/'), context.getFilename().replaceAll('\\', '/'))
}

function rendererListeners(context, file) {
  function reportModule(node) {
    const target = electronTarget(node, file)
    if (target === electron + 'updateFeeds.json') {
      context.report({ node, messageId: 'renderer-feed-config' })
    } else if (target?.startsWith(electron) && !asset.test(target)) {
      context.report({ node, messageId: 'renderer-main-import', data: { target } })
    }
  }
  return {
    ImportDeclaration(node) {
      if (node.importKind !== 'type' && hasValueSpecifiers(node)) reportModule(node.source)
    },
    ExportNamedDeclaration(node) {
      if (node.source && node.exportKind !== 'type' && hasValueSpecifiers(node)) reportModule(node.source)
    },
    ExportAllDeclaration(node) {
      if (node.exportKind !== 'type') reportModule(node.source)
    },
    ImportExpression(node) {
      reportModule(node.source)
    },
    CallExpression(node) {
      if (isRequire(node.callee)) reportModule(node.arguments[0])
    },
    TSImportEqualsDeclaration(node) {
      if (node.importKind !== 'type' && node.moduleReference.type === 'TSExternalModuleReference') {
        reportModule(node.moduleReference.expression)
      }
    },
  }
}

const syntax = {
  meta: { schema: [], messages },
  create(context) {
    const file = relativeFile(context)
    const listeners = {
      TSAnyKeyword(node) {
        const parent = node.parent
        const cast = parent.typeAnnotation === node &&
          (parent.type === 'TSAsExpression' || parent.type === 'TSTypeAssertion')
        context.report({ node, messageId: cast ? 'cast-any' : 'explicit-any' })
      },
    }
    if (isTest.test(file)) {
      listeners.Literal = node => {
        if (typeof node.value === 'string' && tmpPath.test(node.value)) {
          context.report({ node, messageId: 'test-tmp-path' })
        }
      }
      listeners.TemplateLiteral = node => {
        if (tmpPath.test(node.quasis[0].value.cooked ?? '')) context.report({ node, messageId: 'test-tmp-path' })
      }
    }
    if (file.startsWith(renderer)) Object.assign(listeners, rendererListeners(context, file))
    return listeners
  },
}

export const sourceRules = { syntax, complexity: new eslint.Linter().getRules().get('complexity') }
export const ratchetRules = ['explicit-any', 'cast-any', 'complexity', 'test-tmp-path', 'renderer-main-import']
export const isRatcheted = (rule, file) =>
  rule === 'renderer-main-import' ? isTest.test(file) : rule !== 'renderer-feed-config'
