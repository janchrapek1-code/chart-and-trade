/** A hint's title may be this long at most: a longer first part is a sentence of the description */
export const TITLE_LENGTH = 45;

/**
 * Values in hints are bold, the fixed words not (the user's wish, 2026-12-19): bold() wraps a value in this invisible
 * mark, which the hint box (components/Hints.tsx) draws bold and plainText() takes away for screen readers and labels.
 */
export const BOLD = '\u2063';
export const bold = (value: string | number) => `${BOLD}${value}${BOLD}`;
/** A line of its own that the hint box draws as a separator */
export const HINT_LINE = '\u2500\u2500\u2500';
export const isHintLine = (line: string) => /^\u2500{3,}$/.test(line.trim());
/** A line in a colour of its kind (stopLoss, takeProfit, alarm, trigger, auto, manual: those of their rays), the user's wish, 2026-12-19 */
export const TONE = '\u2064';
export const toned = (kind: string, line: string) => `${TONE}${kind}${TONE}${line}`;
/** A line indented and grey, belonging to the one above it */
export const SUB = '\u2062';
export const subLine = (line: string) => `${SUB}${line}`;
/** A line's tone and the rest */
export function lineMarks(line: string): { tone: string | null; sub: boolean; text: string } {
  let text = line;
  let tone: string | null = null;
  const m = new RegExp(`^${TONE}([a-zA-Z]+)${TONE}`).exec(text);
  if (m) { tone = m[1]; text = text.slice(m[0].length); }
  const sub = text.startsWith(SUB);
  return { tone, sub, text: sub ? text.slice(1) : text };
}
export const plainText = (text: string) => text.split(BOLD).join('').split('\n').map((l) => (isHintLine(l) ? '' : lineMarks(l).text)).join('\n');
/** A line that says what a click (or a key) does: the hint box puts a separator above it (the user's wish, 2026-12-19) */
export const isActionLine = (line: string) => /^\u2063?(Click|Double-click|Shift\+click|Ctrl\+|Delete |Drag )/.test(line.trim());
/**
 * The text with what a click does on a line of its own (a sentence "… . Click to …" is split) and a separator above the first
 * such line, unless it is the first line or already has one.
 */
export function withActions(text: string): string {
  const lines = text.replace(/([.!?:]) (?=(Click|Double-click) )/g, '$1\n').split('\n');
  const out: string[] = [];
  lines.forEach((line, n) => {
    if (n > 0 && isActionLine(line) && !isActionLine(lines[n - 1]) && !isHintLine(lines[n - 1])) out.push(HINT_LINE);
    out.push(line);
  });
  return out.join('\n');
}
/** A text's parts, every second one bold */
export const boldParts = (line: string) => line.split(BOLD);

/**
 * A hint as title and description: the title is the first line's start up to ": " or ". " (Undo, Stop loss, Moving averages),
 * the description what follows, beginning with a capital. Without such a start it is all description.
 */
export function splitHint(text: string): { title: string; description: string } {
  const [first, ...rest] = text.split('\n');
  const m = new RegExp(`^(.{1,${TITLE_LENGTH}}?)(?::|\\.) (\\S[\\s\\S]*)$`).exec(first);
  if (!m || m[1].length > TITLE_LENGTH) return { title: '', description: text };
  // The first letter, also after a bold mark
  const after = m[2].replace(/^(\u2063?)(.)/, (_x, mark: string, c: string) => mark + c.toUpperCase());
  return { title: m[1], description: [after, ...rest].join('\n') };
}
