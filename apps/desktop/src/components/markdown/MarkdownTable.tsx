import '@/i18n/registerMessagingCatalog'
import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Download, Expand } from '@/lib/icons'
import { IconButton } from '@/components/ui/IconButton'
import { DropdownMenu, MenuItem } from '@/components/ui/Menu'
import { PAGE_MODAL_FRAME, Sheet } from '@/components/ui/Sheet'
import { ModalClose } from '@/components/ui/ModalClose'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { notify } from '@/lib/notices'
import { useMobileShell } from '@/hooks/useMobileShell'
import { i18n } from '@/i18n'
import { downloadBlob } from '@/lib/files/download'

/** Where a chat table ends: past this it scrolls inside itself. */

type Format = 'markdown' | 'csv' | 'tsv'

/** The table's cells as drawn (header row first). */
function cellsOf(table: HTMLTableElement): string[][] {
  return [...table.rows].map((row) => [...row.cells].map((cell) => (cell.textContent ?? '').trim()))
}

function tableText(table: HTMLTableElement, format: Format): string {
  const rows = cellsOf(table)
  if (format === 'tsv') return rows.map((row) => row.map((cell) => cell.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
  if (format === 'csv') return rows.map((row) => row.map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',')).join('\n')
  const line = (row: string[]) => `| ${row.map((cell) => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`
  const [head = [], ...body] = rows
  return [line(head), line(head.map(() => '---')), ...body.map(line)].join('\n')
}

/**
 * A desktop copy carries the table itself too (`text/html`), so a document it is pasted into gets a table; the chosen
 * format is its plain text. A phone's WebView refuses that write: there the platform copies the text.
 */
async function copyRich(table: HTMLTableElement, text: string): Promise<void> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([table.outerHTML], { type: 'text/html' }) })])
  } catch (error) {
    notify({ tier: 'error', title: i18n.t('actions.copyFailed', { ns: 'common' }), description: String((error as Error)?.message ?? error) })
    throw error
  }
}

/** A document's table tools: copy and download in the formats a reader pastes into, and a fullscreen view (`onExpand`). */
function TableTools({ table, onExpand }: { table: () => HTMLTableElement | null; onExpand?: () => void }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const [copied, setCopied] = useState(false)
  const element = () => {
    const found = table()
    if (!found) throw new Error('Table not found')
    return found
  }
  const read = (format: Format) => tableText(element(), format)
  const copy = async (format: Format) => {
    if (mobile) await copyTextWithFeedback(() => read(format))
    else await copyRich(element(), read(format))
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  const download = (format: 'csv' | 'markdown') =>
    void downloadBlob(new Blob([read(format)], { type: format === 'csv' ? 'text/csv' : 'text/markdown' }), format === 'csv' ? 'table.csv' : 'table.md')
  const formats: Format[] = ['markdown', 'csv', 'tsv']
  return <div className="flex items-center justify-end gap-1">
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<IconButton size="sm" title={t('message.markdownTable.copy')} aria-label={t('message.markdownTable.copy')} data-md="table-copy-button" data-copied={copied || undefined}>{copied ? <Check size={14} /> : <Copy size={14} />}</IconButton>} />
      <DropdownMenu.Content>
        {formats.map((format) => <MenuItem key={format} onClick={() => void copy(format).catch(() => undefined)}>{t(`message.markdownTable.${format}`)}</MenuItem>)}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<IconButton size="sm" title={t('message.markdownTable.download')} aria-label={t('message.markdownTable.download')}><Download size={14} /></IconButton>} />
      <DropdownMenu.Content>
        {(['csv', 'markdown'] as const).map((format) => <MenuItem key={format} onClick={() => download(format)}>{t(`message.markdownTable.${format}`)}</MenuItem>)}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
    {onExpand && <IconButton size="sm" title={t('message.markdownTable.fullscreen')} aria-label={t('message.markdownTable.fullscreen')} onClick={onExpand}><Expand size={14} /></IconButton>}
  </div>
}

function TableFrame({ props, children, tools, capped, onExpand }: { props: Record<string, unknown>; children?: ReactNode; tools: boolean; capped: boolean; onExpand?: () => void }) {
  const frame = useRef<HTMLDivElement>(null)
  return <div ref={frame} data-md="table-wrapper" data-capped={capped || undefined}>
    {tools && <TableTools table={() => frame.current?.querySelector('table') ?? null} onExpand={onExpand} />}
    <div>
      <table data-md="table" {...props}>{children}</table>
    </div>
  </div>
}

/**
 * A markdown table: it scrolls inside its own box (sideways when wide, down past 300px unless full screen, markdown.css). A document's table
 * (`tools`) also copies, downloads and opens full screen — in the shell's page frame, the same on a phone.
 */
export function MarkdownTable({ node: _node, children, tools, ...props }: { node?: unknown; children?: ReactNode; tools: boolean } & Record<string, unknown>) {
  const { t } = useTranslation('messaging')
  const [expanded, setExpanded] = useState(false)
  return <>
    <TableFrame props={props} tools={tools} capped onExpand={tools ? () => setExpanded(true) : undefined}>{children}</TableFrame>
    {expanded && <Sheet {...PAGE_MODAL_FRAME} ariaLabel={t('message.markdownTable.fullscreen')} onClose={() => setExpanded(false)}>
      <ModalClose floating onClose={() => setExpanded(false)} />
      <div className="gg-md gg-md--comfortable h-full overflow-auto p-4 pt-12"><TableFrame props={props} tools capped={false}>{children}</TableFrame></div>
    </Sheet>}
  </>
}
