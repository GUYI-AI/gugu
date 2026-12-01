interface CsvParseResult {
  rows: string[][];
  truncatedRows: number;
  truncatedColumns: number;
}

export const MAX_PREVIEW_ROWS = 1000;
export const MAX_PREVIEW_COLUMNS = 100;

export function parseCsv(content: string): CsvParseResult {
  content = content.replace(/^\ufeff/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let quotedCell = false;
  let cellStarted = false;
  let truncatedColumns = 0;
  let truncatedRows = 0;

  const pushCell = () => {
    if (row.length < MAX_PREVIEW_COLUMNS) {
      row.push(cell);
    } else {
      truncatedColumns += 1;
    }
    cell = '';
    quotedCell = false;
    cellStarted = false;
  };
  const append = (char: string) => {
    cellStarted = true;
    if (rows.length < MAX_PREVIEW_ROWS && row.length < MAX_PREVIEW_COLUMNS) cell += char;
  };
  const pushRow = () => {
    pushCell();
    if (rows.length < MAX_PREVIEW_ROWS) {
      rows.push(row);
    } else {
      truncatedRows += 1;
    }
    row = [];
  };

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (togglesQuote(char, inQuotes, quotedCell, cellStarted)) {
      quotedCell = true;
      if (inQuotes && content[index + 1] === '"') {
        append('"');
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      pushCell();
    } else if (isLineBreak(char) && !inQuotes) {
      if (char === '\r' && content[index + 1] === '\n') index += 1;
      pushRow();
    } else {
      append(char);
    }
  }

  if (hasPendingRow(quotedCell, cellStarted, row, content)) {
    pushRow();
  }

  return { rows, truncatedRows, truncatedColumns };
}

/** A quote opens a quoted cell, or (inside one) closes it or starts an escaped quote. */
function togglesQuote(char: string, inQuotes: boolean, quotedCell: boolean, cellStarted: boolean): boolean {
  return char === '"' && (inQuotes || (!quotedCell && !cellStarted));
}

function isLineBreak(char: string): boolean {
  return char === '\n' || char === '\r';
}

/** The input ended inside a row that has not been pushed yet. */
function hasPendingRow(quotedCell: boolean, cellStarted: boolean, row: string[], content: string): boolean {
  return quotedCell || cellStarted || row.length > 0 || content.endsWith(',');
}
