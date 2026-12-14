import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type U19ReviewMode = 'control' | 'font' | null

const reviewDir = 'u19-font-review'
const baseFiles = ['review-paint.js']
const fontFiles = [
  'gugu-hans.font-face.css', 'review-tokens.css', 'gugu-hans-common.woff2', 'gugu-hans-rare.woff2',
  'gugu-hans-extended.woff2', 'gugu-hans.OFL.txt', 'gugu-hans-extended.OFL.txt',
]

export function readU19CjkReviewMode(env: NodeJS.ProcessEnv): U19ReviewMode {
  const value = env.GUGU_U19_CJK_FONT
  if (!value) return null
  if (value !== 'control' && value !== 'font') throw new Error('GUGU_U19_CJK_FONT must be control or font.')
  if (env.GUGU_TARGET === 'web' && env.GUGU_TIER !== 'beta') {
    throw new Error('U19 mobile builds require a local Beta review slot, not production.')
  }
  if (env.GUGU_TARGET !== 'web' && !/^acceptance(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(env.GUGU_TIER ?? '')) {
    throw new Error('U19 desktop builds require an isolated acceptance tier, not production or Beta.')
  }
  return value
}

export function applyU19CjkReview(dist: string, assets: string, mode: U19ReviewMode): void {
  if (!mode) return
  const bundled = mode === 'font'
  const files = ['index.html', 'session-embedded.html'].map(name => {
    const path = join(dist, name)
    const html = readFileSync(path, 'utf8')
    if (!/<html(?=\s|>)/i.test(html) || !/<\/head>/i.test(html) || !/<\/body>/i.test(html)
      || html.includes(`${reviewDir}/`)) throw new Error(`U19 expected a fresh renderer entry: ${name}`)
    const sheets = bundled
      ? '  <link rel="stylesheet" href="./u19-font-review/gugu-hans.font-face.css">\n  <link rel="stylesheet" href="./u19-font-review/review-tokens.css">\n'
      : ''
    const marked = bundled ? html.replace(/<html(?=\s|>)/i, '<html data-u19-font-review') : html
    return {
      path,
      html: marked.replace(/<\/head>/i, `${sheets}</head>`).replace(/<\/body>/i,
        '  <script defer src="./u19-font-review/review-paint.js"></script>\n</body>'),
    }
  })
  const output = join(dist, reviewDir)
  mkdirSync(output)
  for (const name of bundled ? [...baseFiles, ...fontFiles] : baseFiles) {
    copyFileSync(join(assets, name), join(output, name))
  }
  for (const entry of files) writeFileSync(entry.path, entry.html)
}
