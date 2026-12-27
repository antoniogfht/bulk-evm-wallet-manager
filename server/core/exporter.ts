/** CSV and XLSX export. XLSX is written directly (a ZIP of XML files), so no extra library is needed. */

import { once } from 'node:events';
import { crc32, createDeflateRaw } from 'node:zlib';
import { AppError } from './errors.ts';

export type Table = string[][];

/** Limit of Excel. */
const MAX_ROWS = 1_048_576;
/** Rows turned into text in one go, so a large file does not stop the app for long. */
const ROWS_PER_PART = 2000;

/**
 * Token names are chosen by strangers. Excel treats a cell starting with = + - @ as a formula,
 * so a leading single quote is added to disarm it.
 */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
}

export function toCsv(table: Table): Buffer {
  const lines = table.map((row) =>
    row
      .map((cell) => {
        const v = safeCell(cell);
        return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
      })
      .join(','),
  );
  // The BOM lets Excel on Windows recognise UTF-8.
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

const xml = (s: string): string =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function* sheetRows(table: Table): Generator<string> {
  const columns = (table[0] ?? []).map((_, i) => columnName(i));
  for (let start = 0; start < table.length; start += ROWS_PER_PART) {
    yield table
      .slice(start, start + ROWS_PER_PART)
      .map((row, i) => {
        const r = start + i;
        const cells = row
          .map(
            (c, column) =>
              `<c r="${columns[column]}${r + 1}" t="inlineStr"${r === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(c)}</t></is></c>`,
          )
          .join('');
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join('');
  }
}

/** Every cell is a string: Excel keeps only 15 digits, so a balance stored as a number would be wrong. */
export async function toXlsx(sheetName: string, table: Table): Promise<Buffer> {
  if (table.length > MAX_ROWS) {
    throw new AppError('TOO_MANY', `An Excel sheet can hold at most ${MAX_ROWS} rows. Export a CSV file instead`);
  }
  const widths = (table[0] ?? [])
    .map((_, i) => {
      const w = Math.min(60, Math.max(10, ...table.slice(0, 200).map((row) => (row[i] ?? '').length + 2)));
      return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
    })
    .join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  return zip([
    [
      '[Content_Types].xml',
      [`${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ],
    [
      '_rels/.rels',
      [`${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ],
    [
      'xl/workbook.xml',
      [`${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${xml(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ],
    [
      'xl/_rels/workbook.xml.rels',
      [`${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ],
    [
      'xl/styles.xml',
      [`${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs></styleSheet>`],
    ],
    [
      'xl/worksheets/sheet1.xml',
      (function* () {
        yield `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${widths ? `<cols>${widths}</cols>` : ''}<sheetData>`;
        yield* sheetRows(table);
        yield '</sheetData></worksheet>';
      })(),
    ],
  ]);
}

/** Compresses text piece by piece, so it never has to be in memory as a whole. */
async function deflate(parts: Iterable<string>): Promise<{ data: Buffer; size: number; crc: number }> {
  const packer = createDeflateRaw();
  const chunks: Buffer[] = [];
  packer.on('data', (chunk: Buffer) => chunks.push(chunk));
  const ended = once(packer, 'end');
  let size = 0;
  let crc = 0;
  for (const part of parts) {
    const bytes = Buffer.from(part, 'utf8');
    size += bytes.length;
    crc = crc32(bytes, crc);
    if (!packer.write(bytes)) await once(packer, 'drain');
  }
  packer.end();
  await ended;
  return { data: Buffer.concat(chunks), size, crc };
}

async function zip(files: [name: string, content: Iterable<string>][]): Promise<Buffer> {
  const bodies: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const { data, size, crc } = await deflate(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 file name
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0x21, 12); // 1980-01-01, so the exported file is reproducible
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    bodies.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dir = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, dir, end]);
}
