import { describe, expect, it } from 'vitest'
import { createLinter, findings, missingTranslators } from '../../../scripts/checks/locale-hook-deps.mts'

async function lint(code: string) {
  return findings(await createLinter().lintText(code, { filePath: 'apps/desktop/src/session/fixture.tsx' }))
}

describe('locale hook deps', () => {
  it('names only the translators among the missing dependencies', () => {
    expect(missingTranslators("React Hook useMemo has a missing dependency: 'translate'. Either include it or remove the dependency array.")).toEqual(['translate'])
    expect(missingTranslators("React Hook useEffect has missing dependencies: 'label', 'spec', and 't'. Either include them or remove the dependency array.")).toEqual(['t'])
    expect(missingTranslators("React Hook useMemo has a missing dependency: 'agents'. Either include it or remove the dependency array.")).toEqual([])
  })

  it('flags a memo that reads translate without listing it, and nothing else', async () => {
    const stale = await lint(`
      import { useMemo } from 'react'
      export function Menu({ agents, translate }: { agents: string[]; translate: (key: string) => string }) {
        const options = useMemo(() => agents.map((id) => ({ id, group: translate('agentsPage.installed') })), [agents])
        return options.length
      }`)
    expect(stale).toHaveLength(1)
    expect(stale[0]).toMatch(/fixture\.tsx:4 translate is read but not listed/)
    expect(await lint(`
      import { useMemo } from 'react'
      export function Menu({ agents, translate, other }: { agents: string[]; other: number; translate: (key: string) => string }) {
        const options = useMemo(() => agents.map((id) => ({ id, other, group: translate('agentsPage.installed') })), [agents, translate])
        return options.length
      }`)).toEqual([])
  })
})
