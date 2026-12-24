/**
 * A small reader of xlsx workbooks: the values of chosen sheets, without formatting. Works in the page and in Node
 * (DecompressionStream), and decompresses only the files it needs, so a statement's large Account Activity costs nothing.
 */
export type CellValue = string | number | null;
/** A sheet's rows by row number − 1, each with its cells by column number − 1 */
export type Rows = CellValue[][];

interface Entry { method: number; size: number; at: number }

function entries(zip: Uint8Array): Map<string, Entry> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This is not an Excel workbook (xlsx).');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const found = new Map<string, Entry>();
  const names = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('The workbook is damaged.');
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = names.decode(zip.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    found.set(name, { method, size, at: start });
    at += 46 + nameLength + extra;
  }
  return found;
}

async function text(zip: Uint8Array, entry: Entry): Promise<string> {
  const raw = zip.slice(entry.at, entry.at + entry.size);
  if (entry.method === 0) return new TextDecoder().decode(raw);
  if (entry.method !== 8) throw new Error('The workbook is compressed in a way that can\'t be read.');
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m);
const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
/** All text of <t> elements inside, as in shared strings with rich text runs */
const texts = (xml: string) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join('');

function column(ref: string) {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? '') n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function sheetRows(xml: string, shared: string[]): Rows {
  const rows: Rows = [];
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(row[1], 'r')) - 1;
    const cells: CellValue[] = [];
    for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r');
      const at = ref ? column(ref) : cells.length;
      const type = attr(c[1], 't');
      const body = c[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: CellValue = null;
      if (type === 's') value = v === undefined ? null : shared[Number(v)] ?? null;
      else if (type === 'inlineStr') value = texts(body);
      else if (type === 'str' || type === 'e' || type === 'b') value = v === undefined ? null : unescape(v);
      else if (v !== undefined) value = Number(v);
      cells[at] = value;
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = null;
    rows[Number.isFinite(r) && r >= 0 ? r : rows.length] = cells;
  }
  for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
  return rows;
}

/** The values of the named sheets that the workbook has (names compared without case) */
export async function readSheets(file: Uint8Array, wanted: string[]): Promise<Record<string, Rows>> {
  const files = entries(file);
  const get = async (name: string) => {
    const entry = files.get(name);
    return entry ? text(file, entry) : undefined;
  };
  const book = await get('xl/workbook.xml');
  const rels = await get('xl/_rels/workbook.xml.rels');
  if (!book || !rels) throw new Error('This is not an Excel workbook (xlsx).');
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  const strings = await get('xl/sharedStrings.xml');
  const shared = strings ? [...strings.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : [];
  const out: Record<string, Rows> = {};
  const lower = wanted.map((w) => w.toLowerCase());
  for (const m of book.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescape(attr(m[0], 'name') ?? '');
    const i = lower.indexOf(name.toLowerCase());
    const target = targets.get(attr(m[0], 'r:id') ?? '');
    if (i < 0 || !target) continue;
    const xml = await get(target);
    if (xml) out[wanted[i]] = sheetRows(xml, shared);
  }
  return out;
}
