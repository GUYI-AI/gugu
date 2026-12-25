import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_PREVIEW_COLUMNS, MAX_PREVIEW_ROWS, parseCsv } from '@renderer/lib/editor/csv-parser';
import './csv-table.css';

const NUMBER = /^[-+−]?[¥$€]?\d[\d,]*(\.\d+)?\s?%?$/;

/**
 * 一段 CSV 正文画成表(本机文件页签与别的机器上的文件页签共用;#6264 远端 CSV 预览照本机这一张)。
 */
export function CsvTable({ content }: { content: string }) {
  const { t } = useTranslation('messaging');
  const parsed = useMemo(() => parseCsv(content), [content]);
  const [header, ...bodyRows] = parsed.rows;
  const columnCount = Math.max(1, ...parsed.rows.map((row) => row.length));
  // A column whose every value is a number lines its digits up at the right, title included.
  const numeric = useMemo(() => Array.from({ length: columnCount }, (_, index) => {
    const values = parsed.rows.slice(1).map((row) => row[index]?.trim()).filter(Boolean);
    return values.length > 0 && values.every((value) => NUMBER.test(value!));
  }), [parsed, columnCount]);
  if (!parsed.rows.length) return <p className="gg-csv-note">{t('chatArea.filePreview.emptyTable')}</p>;
  const cut = [
    parsed.truncatedRows > 0 ? t('chatArea.filePreview.firstRows', { shown: MAX_PREVIEW_ROWS.toLocaleString() }) : null,
    parsed.truncatedColumns > 0 ? t('chatArea.filePreview.firstColumns', { shown: MAX_PREVIEW_COLUMNS.toLocaleString() }) : null,
  ].filter(Boolean);

  return (
    <div className="gg-csv">
      <table>
        <thead>
          <tr>
            {normalizeRow(header, columnCount).map((cell, index) => (
              <th key={index} data-number={numeric[index] || undefined} title={cell}>{cell || t('chatArea.filePreview.column', { index: index + 1 })}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {normalizeRow(row, columnCount).map((cell, cellIndex) => (
                <td key={cellIndex} data-number={numeric[cellIndex] || undefined}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {cut.length ? <p className="gg-csv-note" data-cut="">{t('chatArea.filePreview.tableCut', { parts: cut.join(t('chatArea.filePreview.tableCutJoin')) })}</p> : null}
    </div>
  );
}

function normalizeRow(row: string[], columnCount: number): string[] {
  if (row.length >= columnCount) return row;
  return [...row, ...Array.from({ length: columnCount - row.length }, () => '')];
}
