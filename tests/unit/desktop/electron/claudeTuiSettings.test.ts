import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { claudeTuiSessionArgs, releaseClaudeTuiSettings } from '../../../../apps/desktop/electron/sessionpage/claude-tui-settings'

it("blanks CLAUDE_CODE_EFFORT_LEVEL in a terminal session's settings file, keeping the env it was given", async () => {
  const args = await claudeTuiSessionArgs({
    sessionId: 'tui-effort', cwd: tmpdir(), extraArgs: [], userSettingsProvided: true,
    baseArgs: ['--effort', 'low', '--settings', '{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"max","KEPT":"1"}}'],
    platformSettingsPath: null, fastMode: false, effort: 'low', reviewerModel: 'reviewer',
  })
  try {
    expect(args.slice(0, 3)).toEqual(['--effort', 'low', '--settings'])
    const { env } = JSON.parse(await readFile(args[3]!, 'utf8')) as { env: Record<string, string> }
    expect(env).toEqual({ CLAUDE_CODE_EFFORT_LEVEL: '', KEPT: '1', CLAUDE_CODE_AUTO_MODE_MODEL: 'reviewer' })
  } finally {
    await releaseClaudeTuiSettings('tui-effort')
  }
})
