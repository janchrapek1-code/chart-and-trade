/** Which notifications the user wants (the notification settings window). Kept in the browser. */
export const NOTICE_TYPES = {
  alarm: 'Alarms',
  priceAlert: "eToro's price alerts",
  near: 'Levels that may be reached',
  stopLoss: 'Stop loss reached',
  takeProfit: 'Take profit reached',
  fill: 'Limit orders filled',
  expiry: 'Contracts expired',
  waiting: 'Waiting list messages',
  etoro: 'Other notifications from eToro',
  company: 'Splits, mergers, filings and other news',
} as const;
export type NoticeType = keyof typeof NOTICE_TYPES;
/** Always in the list: reading one confirms it, so hidden ones would stay in the page's title */
export const ALWAYS_SHOWN: NoticeType[] = ['alarm', 'priceAlert'];

export interface NoticeSettings {
  /** Not in the list, the badge or the popup */
  hidden: NoticeType[];
  /** In the list and the badge, but not in the popup */
  quiet: NoticeType[];
  /** A beep when an alarm or price alert is reached */
  sound: boolean;
}

export const NOTICE_SETTINGS_KEY = 'etoro-trading-notice-settings';

export function parseNoticeSettings(text: string | null): NoticeSettings {
  let saved: Partial<NoticeSettings> = {};
  try { saved = JSON.parse(text ?? '{}') ?? {}; } catch { /* the usual ones */ }
  const types = (list: unknown) => (Array.isArray(list) ? list.filter((t): t is NoticeType => Object.hasOwn(NOTICE_TYPES, t)) : []);
  return { hidden: types(saved.hidden).filter((t) => !ALWAYS_SHOWN.includes(t)), quiet: types(saved.quiet), sound: saved.sound !== false };
}

export const isListed = (s: NoticeSettings, t: NoticeType) => !s.hidden.includes(t);
export const popsUp = (s: NoticeSettings, t: NoticeType) => isListed(s, t) && !s.quiet.includes(t);
