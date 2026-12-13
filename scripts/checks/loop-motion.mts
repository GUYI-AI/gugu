// @@@loop-motion — the motion rule (owner 2026-10-30, msg:acb5bc82): a looping animation is CSS (keyframes, paused or
// removed when nobody sees it: data-animation-off, @gugu/session-shared/animation-visibility), never a JS clock that
// redraws the page on every beat. A JS loop keeps the main thread and React busy for as long as it runs.
//
// Finds, in renderer sources (non-test .ts / .tsx under apps/desktop/src and packages/*/src, stories aside):
//  · a function that always schedules itself again with requestAnimationFrame — the call is on every path (no `return`
//    before it, not under a condition), so the loop never ends on its own; a settle/measure loop that stops when it is
//    done is not found;
//  · a setInterval under one second whose own callback sets React state (`setX(…)`) or writes `.style` — a frame clock.
//    A clock of a second or more (elapsed time, countdowns) is not motion.
// A hard rule, no baseline. source-ast.mts runs it over the files it parses.
import ts from 'typescript'

export const isLoopMotionSource = (path: string) =>
  /^(apps\/desktop\/src|packages\/[^/]+\/src)\//.test(path) && /\.tsx?$/.test(path) && !path.endsWith('.d.ts')
  && !/\.(test|spec|stories)\.tsx?$/.test(path) && !/\/(tests|__tests__|stories)\//.test(path)

const calleeName = (call: ts.CallExpression) => {
  const callee = call.expression
  return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
}

const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)

/** The name a function is called by in its own body: its declared name, or the variable / property it is assigned to. */
function selfName(fn: ts.FunctionLikeDeclaration): string | null {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text
  const parent = fn.parent
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(parent.left)) return parent.left.text
  return null
}

/** Walks `node` without entering nested functions. */
function walkOwn(node: ts.Node, visit: (node: ts.Node) => void): void {
  ts.forEachChild(node, (child) => { if (!isFunction(child)) { visit(child); walkOwn(child, visit) } })
}

/** Whether `node` runs only on some paths through `body`: under an if, a ternary, a `&&` / `||` / `??`, a loop or a switch. */
function conditional(node: ts.Node, body: ts.Node): boolean {
  for (let current = node.parent; current && current !== body; current = current.parent) {
    if (ts.isIfStatement(current) || ts.isConditionalExpression(current) || ts.isIterationStatement(current, false)
      || ts.isSwitchStatement(current) || ts.isCatchClause(current)) return true
    if (ts.isBinaryExpression(current) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken].includes(current.operatorToken.kind)) return true
  }
  return false
}

function endlessFrameLoop(fn: ts.FunctionLikeDeclaration): ts.Node | null {
  const name = selfName(fn)
  if (!name || !fn.body) return null
  let returned = false, again: ts.Node | null = null
  walkOwn(fn.body, (node) => {
    if (again) return
    if (ts.isReturnStatement(node)) returned = true
    else if (!returned && ts.isCallExpression(node) && calleeName(node) === 'requestAnimationFrame'
      && node.arguments.length === 1 && ts.isIdentifier(node.arguments[0]!) && node.arguments[0]!.text === name
      && !conditional(node, fn.body!)) again = node
  })
  return again
}

function frameClock(call: ts.CallExpression): boolean {
  if (calleeName(call) !== 'setInterval' || call.arguments.length < 2) return false
  const [callback, delay] = call.arguments as unknown as [ts.Expression, ts.Expression]
  if (!ts.isNumericLiteral(delay) || Number(delay.text.replace(/_/g, '')) >= 1000) return false
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return false
  let draws = false
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^set[A-Z]/.test(node.expression.text)) draws = true
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'style') draws = true
    ts.forEachChild(node, visit)
  }
  visit(callback.body)
  return draws
}

/** 1-based lines of the JS animation loops in one parsed file. */
export function loopMotionLines(source: ts.SourceFile): number[] {
  const lines = new Set<number>()
  const at = (node: ts.Node) => lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
  const visit = (node: ts.Node): void => {
    if (isFunction(node)) { const loop = endlessFrameLoop(node); if (loop) at(loop) }
    if (ts.isCallExpression(node) && frameClock(node)) at(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...lines].sort((a, b) => a - b)
}
