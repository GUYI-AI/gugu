// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import { CsvTable } from './csv-renderer';
import { MAX_PREVIEW_COLUMNS, MAX_PREVIEW_ROWS } from './csv-parser';

it('renders only the bounded CSV table and reports omitted multiline rows and columns', async () => {
  await i18n.changeLanguage('en-US');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const header = Array.from({ length: MAX_PREVIEW_COLUMNS }, (_, index) => `column-${index}`).join(',');
  const body = Array.from({ length: MAX_PREVIEW_ROWS - 1 }, (_, index) => `row-${index}`).join('\n');
  try {
    await act(async () => root.render(<CsvTable content={header + ',"hidden\nheader"\n' + body + '\n"hidden\nrow"'} />));
    expect(host.querySelectorAll('thead th')).toHaveLength(MAX_PREVIEW_COLUMNS);
    expect(host.querySelectorAll('tbody tr')).toHaveLength(MAX_PREVIEW_ROWS - 1);
    expect(host.textContent).not.toContain('hidden');
    expect(host.querySelector('[data-cut]')?.textContent).toBe('Showing the first 1,000 rows and 100 columns');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('lines a column of numbers up at the right, its title included, and leaves words at the left', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<CsvTable content={'shop,members,rate,note\nRiver,"1,280",36.8%,12\nWest,1142,-1.4%,none\n'} />));
    const marked = (row: string) => [...host.querySelectorAll(`${row} > *`)].map((cell) => cell.hasAttribute('data-number'));
    expect(marked('thead tr')).toEqual([false, true, true, false]);
    expect(marked('tbody tr:last-child')).toEqual([false, true, true, false]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
