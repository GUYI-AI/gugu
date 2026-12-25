// The server's command line and its installer speak the terminal's language. Programs read some of these lines too: the
// desktop app over SSH (ssh-install/logic.ts), from releases that only know the Chinese ones.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cliText } from '../../../../apps/desktop/electron/server/cli-text'
import { classifyInstallFailure, isCloudUnreachable, isNoInternet, serviceWarnings } from '../../../../apps/desktop/electron/server/ssh-install/logic'

const HAN = /\p{Script=Han}/u
const INSTALL_SH = path.resolve(__dirname, '../../../../scripts/gugu-server/install.sh')
const english = cliText({ LANG: 'en_US.UTF-8' })
const chinese = cliText({ LANG: 'zh_CN.UTF-8' })

/** Every sentence of a text, functions called with the arguments they take. */
function sentences(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') {
    const machine = { pid: 1, version: '1.0.0', limit: 'tunnel', used: 3, max: 3 }
    return [machine, null].flatMap((first) => sentences((value as (...args: unknown[]) => unknown)(first, 'x', 'y')))
  }
  return Object.values(value as object).flatMap(sentences)
}

describe('gugu-server command line text', () => {
  it('is Chinese for a Chinese locale and English for every other', () => {
    for (const env of [{ LANG: 'zh_CN.UTF-8' }, { LANG: 'zh_TW' }, { LANG: 'en_US.UTF-8', LC_ALL: 'zh_CN.UTF-8' }, { LANG: 'C', LC_MESSAGES: 'zh_CN' }]) {
      expect(cliText(env), JSON.stringify(env)).toBe(chinese)
    }
    for (const env of [{}, { LANG: '' }, { LANG: 'C.UTF-8' }, { LANG: 'fr_FR.UTF-8' }, { LANG: 'zh_CN.UTF-8', LC_ALL: 'C' }]) {
      expect(cliText(env), JSON.stringify(env)).toBe(english)
    }
  })

  it('has no Chinese character in English', () => {
    expect(sentences(english).filter((text) => HAN.test(text))).toEqual([])
    expect(sentences(english)).toHaveLength(sentences(chinese).length)
  })

  it('still tells the desktop app what is missing after the service is registered', () => {
    for (const { service } of [english, chinese]) {
      expect(serviceWarnings(`${service.needsLinger}\n  sudo loginctl enable-linger alice\n`)).toEqual([{ kind: 'lingerMissing', user: 'alice' }])
      expect(serviceWarnings(`${service.noSystemdSession}\n${service.noCrontab}\n`)).toEqual([{ kind: 'noReboot' }])
    }
    for (const { login } of [english, chinese]) expect(isCloudUnreachable(login.noNetwork('api.example.test (ENOTFOUND)'))).toBe(true)
  })
})

describe('install.sh', () => {
  const source = readFileSync(INSTALL_SH, 'utf8')

  it('says everything in both languages', () => {
    const calls = [...source.matchAll(/(?:^|[;|& ])(?:say|die) "((?:[^"$]|\$\([^)]*\)|\$)*)"(?: "((?:[^"$]|\$\([^)]*\)|\$)*)")?/gm)].filter(([, zh]) => HAN.test(zh!))
    expect(calls.length).toBeGreaterThan(40)
    for (const [call, , en] of calls) {
      expect(en, call).toBeTruthy()
      expect(en, call).not.toMatch(HAN)
    }
  })

  it('stays Chinese without a terminal, so released desktop apps recognise the failure', () => {
    const run = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync('sh', [INSTALL_SH, ...args], {
      env: { PATH: process.env.PATH, HOME: path.join(__dirname, 'no-such-home'), LANG: 'en_US.UTF-8', ...env }, encoding: 'utf8' })
    expect(run({}, '--nonsense')).toMatchObject({ status: 2, stderr: '不认识的参数:--nonsense\n' })
    expect(run({ GUGU_SERVER_HOME: '/dev/null/server' })).toMatchObject({ status: 1, stderr: expect.stringContaining('安装失败:建不了 /dev/null/server\n') })
    // The sentences those apps look for.
    const chineseOnly = source.replace(/" "[^\n]*/g, '"')
    for (const sentence of chineseOnly.match(/die "(?:查不到版本信息|下载失败:)[^"]*/g)!) expect(isNoInternet({ code: 1, stdout: '', stderr: `安装失败:${sentence.slice(5)}` })).toBe(true)
    expect(chineseOnly.match(/die "这个包(?:连的是另一个后端|没有后端标识)[^"]*/g)!.map(classifyInstallFailure)).toEqual(['otherBackend', 'otherBackend'])
    expect(chineseOnly.match(/die "这个包在本机跑不起来[^"]*/g)!.map(classifyInstallFailure)).toEqual(['noExec', 'noExec'])
  })
})
