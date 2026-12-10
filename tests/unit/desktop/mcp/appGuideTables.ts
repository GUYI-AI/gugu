import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { APP_PALETTE_COLORS, APP_PALETTE_SCALES, appPaletteCss } from '../../../../apps/desktop/src/session/app-runtime/ui/app-palette.mjs'
import { HOST_ELEMENTS, type HostElement } from '../../../../apps/desktop/src/session/app-runtime/ui/ui-elements'

// The interface tables of the App guide pages (docs/guides/apps), written from the code they describe. A page holds each
// between `<!-- table: name -->` and `<!-- /table -->`; appGuidePages.test.ts keeps the page equal to it (`vitest -u` rewrites it).

const ROOT = join(__dirname, '../../../..')
export const PAGES_DIR = join(ROOT, 'docs/guides/apps')

/** Every page, by its path under docs/guides/apps. */
export const pageFiles = (): string[] =>
  readdirSync(PAGES_DIR, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md') && !name.startsWith('apps-')).map((name) => name.replaceAll('\\', '/')).sort()
export const readPage = (file: string): string => readFileSync(join(PAGES_DIR, file), 'utf8')
export const topicOfPage = (file: string): string => `apps/${relative('.', file).replaceAll('\\', '/').slice(0, -'.md'.length)}`

const since = (version: number | undefined) => version === undefined ? '' : ` (API ${version})`

function elementsTable(elements: Readonly<Record<string, HostElement>>): string {
  return Object.entries(elements).map(([name, element]) => [
    `- \`<${name}>\`${since(element.since)}: ${element.says}.`,
    ...Object.entries(element.attributes).map(([attribute, row]) => `  - \`${attribute}\`${since(row.since)}: ${row.says}`),
    ...Object.entries(element.members ?? {}).map(([member, says]) => `  - ${member.includes('`') ? member : `\`${member}\``}: ${says}`),
  ].join('\n')).join('\n')
}

/** Colours by what they are for, names for the same thing together; scales by family, each step with its size. */
function tokensTable(): string {
  const uses = new Map<string, string[]>()
  for (const [name, , says] of APP_PALETTE_COLORS) uses.set(says, [...(uses.get(says) ?? []), `\`${name}\``])
  const css = appPaletteCss(readFileSync(join(ROOT, 'apps/desktop/src/styles/tokens.css'), 'utf8'))
  const families = new Map<string, string[]>()
  for (const [name] of APP_PALETTE_SCALES) {
    const value = css.slice(css.indexOf(`${name}: `) + name.length + 2).split(';', 1)[0]!
    const [, family, step] = /^(--em-.+)-([^-]+)$/.exec(name) ?? [null, name, null]
    if (step === null) families.set(`\`${name}\``, [value])
    else families.set(`\`${family}-*\``, [...(families.get(`\`${family}-*\``) ?? []), /^[\d.]+(px|ms)$/.test(value) ? `${step} ${value}` : step!])
  }
  return [
    ...[...uses].map(([says, names]) => `- ${names.join(', ')}: ${says}`),
    ...[...families].map(([family, steps]) => `- ${family}: ${steps.join(', ')}`),
  ].join('\n')
}

function pagesTable(section: string): string {
  return pageFiles().filter((file) => file.startsWith(`${section}/`)).map((file) => `- \`${topicOfPage(file)}\`: ${readPage(file).split('\n', 1)[0]!.slice('# '.length)}`).join('\n')
}

/** What a page's marker stands for; an unknown name throws. */
export function tableOf(name: string, elements: Readonly<Record<string, HostElement>> = HOST_ELEMENTS): string {
  if (name === 'elements') return elementsTable(elements)
  if (name === 'tokens') return tokensTable()
  if (name.startsWith('pages ')) return pagesTable(name.slice('pages '.length))
  throw new Error(`no interface table named ${name}`)
}

const TABLE = /<!-- table: (.+?) -->\n[\s\S]*?<!-- \/table -->/g
export const tablesIn = (text: string): string[] => [...text.matchAll(TABLE)].map(([, name]) => name!)
export const withTables = (text: string, elements?: Readonly<Record<string, HostElement>>): string =>
  text.replace(TABLE, (_, name: string) => `<!-- table: ${name} -->\n${tableOf(name, elements)}\n<!-- /table -->`)

/** A page's runnable example: its fenced blocks by the file name written before each (`main.html`, `app.js`). */
export function exampleOf(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/`([\w./-]+)`:\n\n```\w+\n([\s\S]*?)```/g)].map(([, name, code]) => [name!, code!]))
}
