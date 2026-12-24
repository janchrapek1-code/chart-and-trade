import { crc32, deflateRawSync } from 'node:zlib';

/**
 * A small writer of Excel workbooks (.xlsx): text, numbers, dates and formulas with a few styles. Formulas are written
 * without results; the workbook asks Excel to calculate everything when it is opened.
 */

export interface Style {
  font?: 'bold' | 'title' | 'muted';
  /** The pale blue of table headers */
  header?: boolean;
  /** An Excel number format, such as '$#,##0.00' */
  format?: string;
  wrap?: boolean;
  center?: boolean;
  /** orange = a result (as in the user's tax sheet), input = a cell to type into */
  fill?: 'orange' | 'input';
}
/** A formula is written without the leading = */
export type Value = string | number | Date | { formula: string } | null | undefined;
export interface Cell { value: Value; style?: Style }
export interface Sheet {
  name: string;
  /** Column widths in characters */
  widths?: number[];
  /** Rows from row 1; a cell is a value or a value with a style */
  rows: (Value | Cell)[][];
  /** Row heights in points, by row number from 1 */
  heights?: Record<number, number>;
  /** Rows and columns that stay in view when scrolling */
  freeze?: { rows: number; columns: number };
  /** The range that gets filter buttons, such as A1:Q100 */
  filter?: string;
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Characters XML doesn't allow at all
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
export const column = (n: number) => {
  let s = '';
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};
/** Excel counts days from 1900, as if 1900 had been a leap year */
const serial = (d: Date) => d.getTime() / 86_400_000 + 25569;
const isCell = (c: Value | Cell): c is Cell => typeof c === 'object' && c !== null && !(c instanceof Date) && 'value' in c;

class Styles {
  private formats = new Map<string, number>();
  private xfs = new Map<string, number>();
  private list: string[] = [];
  constructor() { this.id({}); }

  id(s: Style): number {
    const key = JSON.stringify([s.font, s.header, s.format, s.wrap, s.center, s.fill]);
    let id = this.xfs.get(key);
    if (id !== undefined) return id;
    let fmt = 0;
    if (s.format) {
      fmt = this.formats.get(s.format) ?? 164 + this.formats.size;
      this.formats.set(s.format, fmt);
    }
    const font = s.font ? { bold: 1, title: 2, muted: 3 }[s.font] : 0;
    const fill = s.fill ? { orange: 3, input: 4 }[s.fill] : s.header ? 2 : 0;
    const align = s.wrap || s.center ? `<alignment${s.center ? ' horizontal="center"' : ''} vertical="${s.wrap ? 'center' : 'bottom'}"${s.wrap ? ' wrapText="1"' : ''}/>` : '';
    this.list.push(`<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0"${fmt ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${align ? ` applyAlignment="1">${align}</xf>` : '/>'}`);
    id = this.list.length - 1;
    this.xfs.set(key, id);
    return id;
  }

  toXml() {
    const formats = [...this.formats].map(([f, id]) => `<numFmt numFmtId="${id}" formatCode="${xml(f)}"/>`).join('');
    const font = (extra: string, size = 10, color = '') => `<font>${extra}<sz val="${size}"/>${color}<name val="Arial"/><family val="2"/></font>`;
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + (this.formats.size ? `<numFmts count="${this.formats.size}">${formats}</numFmts>` : '')
      + `<fonts count="4">${font('')}${font('<b/>')}${font('<b/>', 14)}${font('<i/>', 9, '<color rgb="FF666666"/>')}</fonts>`
      + '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/><bgColor indexed="64"/></patternFill></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FFF79646"/><bgColor indexed="64"/></patternFill></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${this.list.length}">${this.list.join('')}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }
}

function sheetXml(sheet: Sheet, styles: Styles) {
  const rows = sheet.rows.map((row, i) => {
    const r = i + 1;
    const cells = row.map((c, j) => {
      const { value, style } = isCell(c) ? c : { value: c, style: undefined };
      if (value === null || value === undefined || value === '') return style ? `<c r="${column(j + 1)}${r}" s="${styles.id(style)}"/>` : '';
      const ref = `${column(j + 1)}${r}`;
      const s = style ? ` s="${styles.id(style)}"` : '';
      if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : '';
      if (value instanceof Date) return `<c r="${ref}"${s}><v>${serial(value)}</v></c>`;
      if (typeof value === 'object') return `<c r="${ref}"${s}><f>${xml(value.formula)}</f></c>`;
      return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
    }).join('');
    const height = sheet.heights?.[r];
    return `<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  const f = sheet.freeze;
  const top = f && `${column(f.columns + 1)}${f.rows + 1}`;
  const pane = f && (f.rows || f.columns)
    ? `<pane${f.columns ? ` xSplit="${f.columns}"` : ''}${f.rows ? ` ySplit="${f.rows}"` : ''} topLeftCell="${top}" activePane="${f.rows && f.columns ? 'bottomRight' : f.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
    : '';
  const cols = sheet.widths?.length ? `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="13.2"/>${cols}<sheetData>${rows}</sheetData>`
    + (sheet.filter ? `<autoFilter ref="${sheet.filter}"/>` : '') + '</worksheet>';
}

/** Files into a zip archive, compressed */
export function zip(files: [string, string | Buffer][]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // names in UTF-8
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0x21, 12); // 1980-01-01
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    head.writeUInt16LE(0, 28);
    local.push(head, nameBytes, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(0x21, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += head.length + nameBytes.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

export function workbook(sheets: Sheet[]): Buffer {
  const styles = new Styles();
  const sheetFiles = sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, styles)] as [string, string]);
  const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;
  const filters = sheets.map((s, i) => s.filter
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xml(`${quoted(s.name)}!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}`)}</definedName>` : '').join('');
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '</Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
      + (filters ? `<definedNames>${filters}</definedNames>` : '') + '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles.toXml()],
    ...sheetFiles,
  ]);
}
