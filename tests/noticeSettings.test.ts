import { describe, expect, it } from 'vitest';
import { noticeFrameKeys } from '../components/nearLevels';
import { isListed, parseNoticeSettings, popsUp } from '../shared/noticeSettings';

describe('notification settings', () => {
  it('shows everything until told otherwise, and always alarms', () => {
    const usual = parseNoticeSettings(null);
    expect(usual).toEqual({ hidden: [], quiet: [], sound: true });
    const s = parseNoticeSettings(JSON.stringify({ hidden: ['fill', 'alarm', 'gone'], quiet: ['near'], sound: false }));
    expect(s).toEqual({ hidden: ['fill'], quiet: ['near'], sound: false });
    expect([isListed(s, 'fill'), popsUp(s, 'fill'), isListed(s, 'near'), popsUp(s, 'near'), popsUp(s, 'alarm')]).toEqual([false, false, true, false, true]);
  });

  it('knows the frames that a near notification names', () => {
    const levels = [{ kind: 'stopLoss' as const, price: 10 }, { kind: 'trigger' as const, price: 12 }];
    expect(noticeFrameKeys('demo', { id: 'x', symbol: 'AAPL', levels })).toEqual(['demo|AAPL|stopLoss|10', 'demo|AAPL|trigger|12']);
    // Older ones only had their id
    expect(noticeFrameKeys('demo', { id: 'near:main:123:takeProfit:15.5', symbol: 'AAPL', of: { kind: 'position', id: '123' } })).toEqual(['demo|AAPL|takeProfit|15.5']);
    expect(noticeFrameKeys('demo', { id: 'near:main:order:7:trigger:3', symbol: 'AAPL', of: { kind: 'order', id: 'order:7' } })).toEqual(['demo|AAPL|trigger|3']);
    expect(noticeFrameKeys('demo', { id: 'near:main:20000:123:stopLoss', symbol: 'AAPL', of: { kind: 'position', id: '123' } })).toEqual([]);
  });
});
