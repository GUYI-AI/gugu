import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
const declarations = source.statements.filter(statement => {
  if (ts.isFunctionDeclaration(statement)) return statement.name?.text === 'appStatePath'
  if (!ts.isVariableStatement(statement)) return false
  return statement.declarationList.declarations.some(declaration =>
    ts.isIdentifier(declaration.name) && ['readAppState', 'writeAppState'].includes(declaration.name.text))
})
if (declarations.length !== 3) throw new Error('Missing desktop app state declarations')
const { outputText } = ts.transpileModule(
  declarations.map(statement => statement.getText(source)).join('\n') + '\n;({ readAppState, writeAppState })',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
)

it('reads and writes app-state.json through the existing helpers using the live userData path', () => {
  const state = { closeToTrayHintShown: true }
  const app = { getPath: vi.fn().mockReturnValueOnce('/before').mockReturnValueOnce('/after') }
  const readStateFile = vi.fn(() => state)
  const writeStateFile = vi.fn()
  const ports: {
    readAppState(): Record<string, unknown>
    writeAppState(state: Record<string, unknown>): void
  } = runInNewContext(outputText, { app, join, readStateFile, writeStateFile })

  expect(app.getPath).not.toHaveBeenCalled()
  expect(ports.readAppState()).toBe(state)
  ports.writeAppState(state)
  expect(app.getPath.mock.calls).toEqual([['userData'], ['userData']])
  expect(readStateFile).toHaveBeenCalledExactlyOnceWith(join('/before', 'app-state.json'))
  expect(writeStateFile).toHaveBeenCalledExactlyOnceWith(join('/after', 'app-state.json'), state)
})
