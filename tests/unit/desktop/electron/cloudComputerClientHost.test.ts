import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type ClientOptions = { baseUrl: string; anonKey: string; accessToken: () => Promise<string> }

function loadClientWiring() {
  const getAuth = vi.fn<() => Promise<{ accessToken: string; userId: string } | null>>()
    .mockResolvedValue({ accessToken: 'personal-first', userId: 'owner' })
  const globals = {
    desktopAuthProvider: () => ({ getAuth }),
    cloudComputerBaseUrl: vi.fn<() => string | null>().mockReturnValue('https://compute.example.test'),
    cloudComputerEnabled: () => true,
    getSupabaseUrl: () => 'https://identity.example.test',
    getSupabaseAnonKey: () => 'anon',
    teamAccountTokenHint: (token: string) => token.startsWith('personal-') ? 'personal' : token,
    createCloudComputerClient: vi.fn((options: ClientOptions) => options),
    process: { env: { GUGU_CLOUD_COMPUTER_URL: 'https://override.example.test' } },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('async function cloudComputerClient(')
  const end = source.indexOf('const inheritedOwnerTimeZone', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const open = runInNewContext(`${outputText}\ncloudComputerClient`, globals) as () => Promise<ClientOptions | null>
  return { open, getAuth, ...globals }
}

describe('desktop cloud computer client wiring', () => {
  it('does not resolve auth when the configured feature has no service URL', async () => {
    const f = loadClientWiring()
    f.cloudComputerBaseUrl.mockReturnValueOnce(null)
    await expect(f.open()).resolves.toBeNull()
    expect(f.cloudComputerBaseUrl).toHaveBeenCalledExactlyOnceWith({
      enabled: true, override: 'https://override.example.test', supabaseUrl: 'https://identity.example.test',
    })
    expect(f.getAuth).not.toHaveBeenCalled()
    expect(f.createCloudComputerClient).not.toHaveBeenCalled()
  })

  it('does not instantiate the spending client under a team or unrecognized account', async () => {
    const f = loadClientWiring()
    for (const accessToken of ['team', 'unknown']) {
      f.getAuth.mockResolvedValueOnce({ accessToken, userId: 'owner' })
      await expect(f.open()).resolves.toBeNull()
    }
    expect(f.createCloudComputerClient).not.toHaveBeenCalled()
  })

  it('uses fresh personal credentials and rejects team tokens or sign-out after opening', async () => {
    const f = loadClientWiring()
    const client = await f.open()
    expect(client).toMatchObject({ baseUrl: 'https://compute.example.test', anonKey: 'anon' })
    f.getAuth.mockResolvedValueOnce({ accessToken: 'personal-rotated', userId: 'owner' })
    await expect(client!.accessToken()).resolves.toBe('personal-rotated')
    f.getAuth.mockResolvedValueOnce({ accessToken: 'team', userId: 'team-owner' })
    await expect(client!.accessToken()).rejects.toThrow('Cloud computer spending requires a separate personal account')
    f.getAuth.mockResolvedValueOnce(null)
    await expect(client!.accessToken()).rejects.toThrow('this machine is not signed in')
  })
})
