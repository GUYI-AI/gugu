// Builds the README contributors wall: one self-contained SVG of round avatars (rasterised to PNG by the workflow: release assets are served as octet-stream, which <img> will not render for SVG).
// Usage: node scripts/contributors-wall.mjs <repo> <out.svg>   (GH_TOKEN optional, avoids rate limits)
// Excluded: every Bot account, plus the AI co-author accounts GitHub lists as contributors.
import { writeFileSync } from 'node:fs'

const EXCLUDED = new Set(['claude', 'codex'])
const SIZE = 48
const GAP = 8
const COLUMNS = 12

const [repo, out] = process.argv.slice(2)
if (!repo || !out) throw new Error('usage: contributors-wall.mjs <repo> <out.svg>')

const headers = { Accept: 'application/vnd.github+json' }
if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`
const get = async (url) => {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res
}

const people = []
for (let page = 1; ; page++) {
  const batch = await (await get(`https://api.github.com/repos/${repo}/contributors?per_page=100&page=${page}`)).json()
  people.push(...batch)
  if (batch.length < 100) break
}
const shown = people.filter((p) => p.type === 'User' && !p.login.endsWith('[bot]') && !EXCLUDED.has(p.login))
if (shown.length === 0) throw new Error('no contributors left after filtering')

const cells = []
for (const [i, p] of shown.entries()) {
  const img = await get(`${p.avatar_url}${p.avatar_url.includes('?') ? '&' : '?'}s=${SIZE * 2}`)
  const href = `data:${img.headers.get('content-type')};base64,${Buffer.from(await img.arrayBuffer()).toString('base64')}`
  const x = (i % COLUMNS) * (SIZE + GAP)
  const y = Math.floor(i / COLUMNS) * (SIZE + GAP)
  cells.push(
    `<a href="https://github.com/${p.login}" target="_blank"><title>${p.login}</title>` +
      `<image x="${x}" y="${y}" width="${SIZE}" height="${SIZE}" clip-path="url(#round)" href="${href}"/></a>`,
  )
}
const width = Math.min(shown.length, COLUMNS) * (SIZE + GAP) - GAP
const height = Math.ceil(shown.length / COLUMNS) * (SIZE + GAP) - GAP
writeFileSync(
  out,
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><clipPath id="round" clipPathUnits="objectBoundingBox"><circle cx=".5" cy=".5" r=".5"/></clipPath></defs>${cells.join('')}</svg>\n`,
)
console.error(`${shown.length} contributors, ${people.length - shown.length} excluded`)
console.log(`${width},${height}`) // window size for the rasteriser
