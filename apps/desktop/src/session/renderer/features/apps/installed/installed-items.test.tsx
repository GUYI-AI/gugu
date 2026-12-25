import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InstalledItems } from './InstalledItems'

// A folder's rows sit under its name: a long path cut at the end would hide that very name, so the path is the
// heading's hover text, and the group's key (two folders of one name stay apart).
describe('installed list group headings', () => {
  const list = (groupLabels?: Map<string, { text: string; title: string }>) => renderToStaticMarkup(
    <InstalledItems section="skills" query="" setQuery={() => {}} unfolded={new Set()} setUnfolded={() => {}} groupLabels={groupLabels}
      items={[
        { id: 'a', name: 'paper-notes', group: '/Users/me/work/one/First', icon: () => null },
        { id: 'b', name: 'lit-review', group: '/Users/me/work/two/First', icon: () => null },
      ]} />)

  it('heads a labelled group with its words and keeps the key as its hover text', () => {
    const labels = new Map([
      ['/Users/me/work/one/First', { text: 'Folder First', title: '/Users/me/work/one/First' }],
      ['/Users/me/work/two/First', { text: 'Folder First', title: '/Users/me/work/two/First' }],
    ])
    const html = list(labels)
    expect(html).toContain('<h4 class="gg-installed-group" title="/Users/me/work/one/First">Folder First</h4>')
    expect(html).toContain('<h4 class="gg-installed-group" title="/Users/me/work/two/First">Folder First</h4>')
  })

  it('heads an unlabelled group with its key', () => {
    expect(list()).toContain('<h4 class="gg-installed-group">/Users/me/work/one/First</h4>')
  })
})
