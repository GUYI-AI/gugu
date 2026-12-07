import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

/**
 * Where the main process registers IPC, read from source (main.ts is never imported: importing it boots the app).
 *
 * One entry per registration site, in source order:
 * - `ipcMain.handle/on/once/handleOnce/removeHandler(<channel>, …)`, and `handleIpc(ipcMain, <channel>, …)` as `handle`;
 * - `handleShellChannel(<channel>, …)` (main.ts's wrapper that also serves remote device sessions);
 * - a call to a helper that registers a whole family of channels itself (`register…Ipc(…)` and the few others
 *   below), kept as one opaque entry named after the helper.
 *
 * A call listed in `extracted` (function or method name → module containing its declaration) is expanded in place: its own
 * registrations are listed at the call site, with the call site's context. Moving a block of registrations out
 * of main.ts into such a function therefore leaves the list unchanged, while dropping, renaming or reordering a
 * channel, or calling the function from a different place, changes it.
 *
 * `context` is the chain of functions enclosing the site, so that registering at load time differs from
 * registering inside `app.whenReady()` or inside a helper.
 */
type IpcSite = { style: string; channel: string; context: string }

const IPC_MAIN_METHODS = new Set(['handle', 'on', 'once', 'handleOnce', 'removeHandler', 'removeAllListeners'])
const HELPER_NAME = /^(register\w*Ipc\w*|registerErrorSummary\w+|registerFileViewerMenus|setupRendererCommandIpcHandlers|bootEmdashModule)$/

export function mainIpcSites(mainFile: string, extracted: Record<string, string> = {}): IpcSite[] {
  return sitesIn(parse(mainFile), undefined, mainFile, extracted, [])
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

/** `ipcMain.<method>(<channel>, …)`, or `handleIpc(ipcMain, <channel>, …)` (a `handle`). */
function ipcMainCall(node: ts.CallExpression, text: (node: ts.Node) => string): { style: string; channel?: ts.Expression } | undefined {
  const callee = node.expression
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    && callee.expression.text === 'ipcMain' && IPC_MAIN_METHODS.has(callee.name.text)) return { style: callee.name.text, channel: node.arguments[0] }
  if (ts.isIdentifier(callee) && callee.text === 'handleIpc' && node.arguments[0] && text(node.arguments[0]) === 'ipcMain') return { style: 'handle', channel: node.arguments[1] }
  return undefined
}

function sitesIn(
  sourceFile: ts.SourceFile,
  root: ts.Node | undefined,
  file: string,
  extracted: Record<string, string>,
  outer: string[],
): IpcSite[] {
  const sites: IpcSite[] = []
  const text = (node: ts.Node) => node.getText(sourceFile).replace(/\s+/g, ' ')
  const visit = (node: ts.Node, context: string[]) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const channel = node.arguments[0] ? text(node.arguments[0]) : ''
      const targetModule = extracted[text(callee)]
      const main = ipcMainCall(node, text)
      if (main) {
        sites.push({ style: main.style, channel: main.channel ? text(main.channel) : '', context: context.join(' > ') })
      } else if (ts.isIdentifier(callee) && callee.text === 'handleShellChannel') {
        sites.push({ style: 'shell', channel, context: context.join(' > ') })
      } else if (targetModule) {
        const target = resolve(dirname(file), targetModule)
        const moduleFile = parse(target)
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : text(callee)
        const declaration = findDeclaration(moduleFile, name)
        if (!declaration?.body) throw new Error(`${name} is not a function declaration in ${target}`)
        sites.push(...sitesIn(moduleFile, declaration.body, target, extracted, context))
      } else {
        const name = ts.isIdentifier(callee) ? callee.text
          : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
        if (HELPER_NAME.test(name) || name === 'registerIpc') {
          sites.push({ style: 'helper', channel: text(callee), context: context.join(' > ') })
        }
      }
    }
    const scope = scopeName(node, sourceFile)
    ts.forEachChild(node, (child) => visit(child, scope ? [...context, scope] : context))
  }
  if (root) ts.forEachChild(root, (child) => visit(child, outer))
  else ts.forEachChild(sourceFile, (child) => visit(child, outer))
  return sites
}

function findDeclaration(node: ts.Node, name: string): ts.FunctionDeclaration | undefined {
  if (ts.isFunctionDeclaration(node) && node.name?.text === name) return node
  return ts.forEachChild(node, child => findDeclaration(child, name))
}

function scopeName(node: ts.Node, sourceFile: ts.SourceFile): string | undefined {
  if (ts.isFunctionDeclaration(node)) return node.name ? node.name.text : '<function>'
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return undefined
  const parent = node.parent
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression.getText(sourceFile).replace(/\s+/g, ' ')
    // A handler's own body is not a registration context worth naming by its argument position.
    return `${callee.length > 60 ? `${callee.slice(0, 57)}...` : callee}(…)`
  }
  return '<function>'
}
