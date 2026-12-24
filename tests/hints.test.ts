import { describe, expect, it } from 'vitest';
import { HINT_LINE, splitHint, withActions } from '../shared/hints';

describe('splitHint', () => {
  it('takes a short start before a colon or full stop as the title', () => {
    expect(splitHint('Undo: changes to drawings, alarms and watchlists')).toEqual({ title: 'Undo', description: 'Changes to drawings, alarms and watchlists' });
    expect(splitHint('Moving averages. Dotted: how they go on')).toEqual({ title: 'Moving averages', description: 'Dotted: how they go on' });
    expect(splitHint('Stop loss: read only\nSecond line')).toEqual({ title: 'Stop loss', description: 'Read only\nSecond line' });
  });
  it('leaves hints without a short start as description', () => {
    expect(splitHint('Select')).toEqual({ title: '', description: 'Select' });
    expect(splitHint('Delete:')).toEqual({ title: '', description: 'Delete:' });
    const long = 'About <1 % chance of reaching it today, 3 % by the end of the next trading day: more';
    expect(splitHint(long)).toEqual({ title: '', description: long });
  });
});

describe('bold values and separators in hints', () => {
  it('capitalises the description after a bold mark and strips marks for plain text', async () => {
    const { bold, HINT_LINE, isHintLine, plainText, splitHint } = await import('../shared/hints');
    const text = `Market cap: ${bold('large ($25.3B)')}\n${HINT_LINE}\nRest`;
    expect(splitHint(text).description.startsWith(`${bold('L').slice(0, 1)}L`)).toBe(true);
    expect(plainText(text)).toBe('Market cap: large ($25.3B)\n\nRest');
    expect(isHintLine(HINT_LINE)).toBe(true);
    expect(isHintLine('a ─── b')).toBe(false);
  });
});

describe('withActions', () => {
  it('puts a separator above what a click does, on a line of its own', () => {
    expect(withActions('Viewed 1 Dec\nClick to take the last view back.')).toBe(`Viewed 1 Dec\n${HINT_LINE}\nClick to take the last view back.`);
    expect(withActions('Margin added. Double-click to change it.')).toBe(`Margin added.\n${HINT_LINE}\nDouble-click to change it.`);
    expect(withActions('Click each point. Click the last one again.')).toBe('Click each point.\nClick the last one again.');
    expect(withActions(`A\n${HINT_LINE}\nClick it`)).toBe(`A\n${HINT_LINE}\nClick it`);
  });
});
