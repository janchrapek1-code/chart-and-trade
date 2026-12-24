/** A text in pieces, some of which are web addresses. Punctuation behind an address belongs to the sentence, as does a bracket that was opened before it. */
export function linkParts(text: string): { text: string; url?: string }[] {
  const parts: { text: string; url?: string }[] = [];
  let end = 0;
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"]+/gi)) {
    let url = m[0];
    for (;;) {
      const last = url.at(-1)!;
      const open = { ')': '(', ']': '[' }[last];
      if (!/[.,;:!?'\u201d\u2019]/.test(last) && !(open && url.split(last).length > url.split(open).length)) break;
      url = url.slice(0, -1);
    }
    if (!URL.canParse(url)) continue;
    if (m.index > end) parts.push({ text: text.slice(end, m.index) });
    parts.push({ text: url, url });
    end = m.index + url.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
