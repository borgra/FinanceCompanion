import type { Account } from './account';
import type { Holding, HoldingImportRow } from './holding';

const headers = ['Account Name', 'Ticker', 'Name', 'Price', 'Quantity'];
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const escapeCell = (value: string | number) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const createHoldingImportTemplate = (account: Account, holdings: Holding[]) => {
  const rows = [headers.join(',')];
  for (const { security, accountPositions } of holdings) {
    const position = accountPositions.find(({ accountId }) => accountId === account.id);
    if (!position || position.quantity <= 0) continue;
    const price = security.assetType === 'Cash' ? 1 : security.price;
    rows.push([account.name, security.symbol, security.name, price ?? '', position.quantity].map(escapeCell).join(','));
  }
  return [...rows, ''].join('\r\n');
};

const readCsv = (csv: string): string[][] => {
  const input = csv.replace(/^\uFEFF/, '');
  const cell = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  const rows: string[][] = [];
  let row: string[] = [];

  for (;;) {
    const value = cell.exec(input);
    if (!value) throw new Error('The CSV contains invalid quoting.');
    row.push(value[1]?.replace(/""/g, '"') ?? value[2]);
    const separator = input[cell.lastIndex];
    if (separator === ',') {
      cell.lastIndex += 1;
      continue;
    }
    if (separator === undefined || separator === '\r' || separator === '\n') {
      if (row.length > 1 || row[0].trim()) rows.push(row);
      if (separator === undefined) return rows;
      cell.lastIndex += separator === '\r' && input[cell.lastIndex + 1] === '\n' ? 2 : 1;
      row = [];
      continue;
    }
    throw new Error('The CSV contains invalid quoting.');
  }
};

export const parseHoldingImport = (csv: string, account: Account): HoldingImportRow[] => {
  const [columns, ...rows] = readCsv(csv);
  if (columns?.length !== headers.length || headers.some((header, index) => columns[index].trim() !== header)) {
    throw new Error('Use the CSV columns Account Name, Ticker, Name, Price, and Quantity in that order.');
  }
  if (rows.length === 0 || rows.length > 500) throw new Error('The file must contain 1 to 500 data rows.');

  const symbols = new Set<string>();
  return rows.map(([accountName, ...values], index) => {
    const row = index + 2;
    if (values.length !== 4) throw new Error(`Row ${row} must contain five columns.`);
    if (accountName !== account.name) throw new Error(`Row ${row} must use the selected account name (${account.name}).`);
    const [ticker, name, rawPrice, rawQuantity] = values.map((value) => value.trim());
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,23}$/.test(ticker) || !name || name.length > 250) {
      throw new Error(`Row ${row} must contain a valid ticker and name.`);
    }
    const price = rawPrice === '' ? null : Number(rawPrice);
    if (price !== null && (!decimal.test(rawPrice) || price <= 0 || price > 1_000_000)) {
      throw new Error(`Row ${row} has an invalid price.`);
    }
    const quantity = Number(rawQuantity);
    if (!decimal.test(rawQuantity) || quantity < 0 || quantity > 1_000_000_000) {
      throw new Error(`Row ${row} has an invalid quantity.`);
    }
    const symbol = ticker.toUpperCase();
    if (symbols.has(symbol)) throw new Error(`Ticker ${symbol} appears more than once.`);
    symbols.add(symbol);
    return { symbol, name, price, quantity };
  });
};
