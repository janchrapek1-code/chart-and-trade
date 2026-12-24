import { assetOf } from '../shared/assets';
import { bold, subLine, toned } from '../shared/hints';
import { newYork } from '../shared/sessions';
import { dayNumber } from '../shared/watchlist';
import type { AccountView, Alarm, CorporateEvent, LevelChance, NearLevel, NearLevels } from '../shared/types';
import { priceText } from '../shared/decimals';

/**
 * Levels close to being reached, of one row: of a group of them the likeliest of each kind. trigger = a limit order at the broker,
 * auto = an automatic waiting order, manual = another one of the waiting list.
 */
export interface Near { stopLoss?: Shown; takeProfit?: Shown; alarm?: Shown; trigger?: Shown; auto?: Shown; manual?: Shown }
export type Trigger = 'trigger' | 'auto' | 'manual' | 'alarm';
/** today = in the week's frames: it has the day's (today or the next trading day) as well, and is drawn as that */
type Shown = NearLevel & { today?: NearLevel; /** A position's stop loss with added margin: its ray's other colour */ margin?: boolean; /** Of an alarm on a line, whose price moves with it: what a hidden frame is kept by instead */ key?: string };
/** A stop loss gets the colour of added margin from more than this many dollars, as on the chart (the user's wish, 2026-12-19) */
export const MARGIN_COLOR_FROM = 1;
const NAMES = ['stopLoss', 'takeProfit', 'trigger'] as const;
/** The more important first (the user's wish, 2026-12-16): only the first has a frame */
const KINDS = ['stopLoss', 'takeProfit', 'alarm', 'trigger', 'auto', 'manual'] as const;
type Kind = (typeof KINDS)[number];
const CLASSES = { stopLoss: 'stop', takeProfit: 'profit', alarm: 'alarm', trigger: 'order', auto: 'order', manual: 'manual' };
/** As they count. In the week's frames what is only the week's comes first: a week's alarm before today's stop loss. */
const byPriority = (near: Near) => KINDS.filter((kind) => near[kind]).sort((a, b) => Number(!!near[a]!.today) - Number(!!near[b]!.today));
/** Drawn thicker: expected today rather than by the next trading day, or of what is only the week's this week rather than next */
const isThick = (level: Shown) => (level.today ? !!level.today.byToday : !!(level.byToday || level.thisWeek));
/** The one level that has the frame */
export function framedOf(near: Near): Shown | undefined {
  const [first] = byPriority(near);
  return first && near[first];
}
/** A trigger's level as that of its kind */
export const asKind = (near: Near, kind: Trigger): Near => (near.trigger ? { [kind]: near.trigger } : {});

/**
 * Of these levels those that the service found near, today or this week. Not one that was moved since it looked, except with
 * loose: an alarm on a line, whose price moves with the line.
 */
export function nearOf(near: AccountView['near'], id: string, levels: Partial<Record<(typeof NAMES)[number], number>>, week: boolean, loose = false): Near {
  const all: NearLevels | undefined = near?.[id];
  const found: Near = {};
  for (const name of NAMES) {
    const level = (week ? all?.week : all)?.[name];
    if (!level || (level.price !== levels[name] && !(loose && levels[name] !== undefined))) continue;
    const today = week ? all?.[name] : undefined;
    found[name] = today?.price === level.price ? { ...level, today } : level;
  }
  return found;
}

/** The chance of a level. Not of one that was moved since the service looked. */
export function chanceOf(chances: AccountView['chances'], id: string, name: (typeof NAMES)[number], price: number | undefined, loose = false): LevelChance | undefined {
  const found = chances?.[id]?.[name];
  return found && (found.price === price || (loose && price !== undefined)) ? found : undefined;
}

export const percentChance = (chance: number) => (chance < 0.005 ? '<1 %' : `${Math.min(99, Math.round(chance * 100))} %`);

export const chanceHint = (c: LevelChance) =>
  `About ${percentChance(c.today)} chance of reaching it ${c.next ? 'on the next trading day' : 'today'}, ${percentChance(c.day)} ${c.next ? 'within the next two' : 'by the end of the next trading day'}, ${percentChance(c.week)} ${c.coming ? 'within the next two weeks' : 'by the end of next week'}`;

export function likeliest(list: Near[]): Near {
  const found: Near = {};
  for (const own of list) {
    for (const kind of KINDS) {
      const [a, b] = [own[kind], found[kind]];
      if (!a) continue;
      // One that is only the week's before one of the day's, as their frames; then one whose frame is thicker
      const [onlyWeek, sooner] = [Number(!a.today) - Number(!b?.today), Number(isThick(a)) - Number(!!b && isThick(b))];
      if (!b || (onlyWeek || sooner || (a.today?.chance ?? a.chance) - (b.today?.chance ?? b.chance)) > 0) found[kind] = a;
    }
  }
  return found;
}

type Account = Pick<AccountView, 'positions' | 'orders' | 'waiting' | 'near'> | null | undefined;
type Alarms = Pick<Alarm, 'id' | 'symbol' | 'price' | 'triggered' | 'line'>[];
/** What a level's frame is kept by when hidden */
const idOf = (level: Shown) => level.key ?? level.price;
/** The watchlist's, by asset: every level of its positions, orders, waiting orders and alarms that has a frame */
export function levelsByAsset(account: Account, week: boolean, alarms: Alarms = []): Map<string, Near[]> {
  const found = new Map<string, Near[]>();
  if (!account) return found;
  const add = (symbol: string, id: string, levels: Parameters<typeof nearOf>[2], kind?: Trigger, margin = false, line = false) => {
    const of = nearOf(account.near, id, levels, week, line);
    const own = kind ? asKind(of, kind) : of;
    if (margin && own.stopLoss) own.stopLoss = { ...own.stopLoss, margin: true };
    if (line && own.alarm) own.alarm = { ...own.alarm, key: id };
    if (!Object.keys(own).length) return;
    const asset = assetOf(symbol);
    found.set(asset, [...found.get(asset) ?? [], own]);
  };
  for (const p of account.positions) add(p.symbol, p.positionId, { stopLoss: p.stopLoss, takeProfit: p.takeProfit }, undefined, (p.addedMargin ?? 0) > MARGIN_COLOR_FROM);
  for (const o of account.orders) add(o.symbol, `order:${o.orderId}`, { trigger: o.triggerRate }, 'trigger');
  for (const w of account.waiting) add(w.symbol, `waiting:${w.id}`, { trigger: w.triggerRate }, w.auto ? 'auto' : 'manual');
  for (const a of alarms) if (!a.triggered) add(a.symbol, `alarm:${a.id}`, { trigger: a.price }, 'alarm', false, !!a.line);
  return found;
}

/** Of those the likeliest of each kind */
export const nearByAsset = (account: Account, week: boolean, alarms: Alarms = []) =>
  new Map([...levelsByAsset(account, week, alarms)].map(([asset, all]) => [asset, likeliest(all)]));

/** The frame's classes: only one, of the level that counts most, dashed if it is only the week's, thicker if it is expected today or, dashed, this week. prefix = for where it only shows if Ext is hidden. */
export function nearFrame(near: Near, week: boolean, prefix = ''): string {
  const [kind] = byPriority(near);
  if (!kind) return '';
  const level = near[kind]!;
  const ofWeek = week && !level.today;
  const how = `${ofWeek ? ' of-week' : ''}${isThick(level) ? (ofWeek ? ' this-week' : ' by-today') : ''}`;
  return `${prefix}near-${CLASSES[kind]}${how}`;
}

/** Each level once (several positions can share one), as Near of one kind */
function eachLevel(all: Near[]): Near[] {
  const found = new Map<string, Near>();
  for (const own of all) {
    for (const kind of KINDS) {
      const level = own[kind];
      if (!level) continue;
      const key = `${kind}|${idOf(level)}`;
      // One kind in each, as a position has both its levels
      found.set(key, likeliest([found.get(key) ?? {}, { [kind]: level }]));
    }
  }
  return [...found.values()];
}
/** The likeliest of each kind, in the frames' priority, whether hidden or not: hiding changes neither which nor their order */
export function nearHint(all: Near[], week: boolean, isHidden: (kind: Kind, id: number | string) => boolean = () => false): string {
  const near = likeliest(all);
  return byPriority(near).map((kind) => {
    const text = saysLevel(kind, near[kind]!, week);
    return isHidden(kind, idOf(near[kind]!)) ? `${text} [frame hidden]` : text;
  }).join('\n');
}

/**
 * For the ticker's hint: the likeliest level of each kind that may be reached, hidden frames too, in the frames' order of kinds
 * (the user's wishes, 2026-12-19: one stop loss, take profit, alarm… of the asset, as notifications tell them)
 */
export function expectedLevels(all: Near[], week: boolean): string[] {
  const near = likeliest(all);
  return KINDS.filter((kind) => near[kind]).map((kind) => saysLevel(kind, near[kind]!, week));
}

/** One level's line: how likely it is reached, and by when */
function saysLevel(kind: Kind, level: Shown, week: boolean): string {
  const when = (level: NearLevel, ofWeek: boolean) => (ofWeek
    ? level.kept ? 'within two weeks of trading' : level.next ? 'within the next two weeks' : 'this week or next'
    : level.kept ? 'within two days of trading' : level.next ? 'within the next two trading days' : 'today or on the next trading day');
  const what = {
    stopLoss: 'May reach the stop loss', takeProfit: 'May reach the take profit', alarm: 'May reach the alarm',
    trigger: 'The order may be filled at', auto: 'The automatic order may be filled at', manual: "May reach the waiting order (it isn't automatic) at",
  };
  const percent = (level: NearLevel) => bold(`${Math.min(99, Math.round(level.chance * 100))} %`);
  const first = level.today ?? level;
  const also = level.today ? `, ${percent(level)} ${when(level, true)}` : '';
  const alone = first.ofToday !== undefined ? ` (${bold(percentChance(first.ofToday))} ${first.next ? 'on the first of them' : 'today'})`
    : week && !level.today && first.ofThisWeek !== undefined ? ` (${bold(percentChance(first.ofThisWeek))} this week)` : '';
  // The kind's colour, and the chance on an indented grey line (the user's wish, 2026-12-19)
  // A stop loss with added margin as its ray, so that it isn't taken for one without (the user's wish, 2026-12-19)
  return `${toned(kind === 'stopLoss' && level.margin ? 'marginStop' : kind, `${what[kind]} ${bold(priceText(level.price))}`)}\n${subLine(`About ${percent(first)} chance of reaching it ${when(first, week && !level.today)}${alone}${also}`)}`;
}

/**
 * Frames that the user hid (a click in one while its ticker is open), by frameKey(). urgency = how urgent the level was when it was
 * hidden or has been since, the lower: 0 = only by next week, THIS_WEEK = this week, 1 = by the next trading day, 2 = today. Whatever
 * makes a frame thicker must be a step here. day = eToro's, then.
 * Kept in the browser, so nothing of it is the service's: notifications come as before.
 */
export type Hidden = Record<string, { urgency: number; day: number }>;
/** A moved level is another one. Alarms are the same on both accounts. */
export const frameKey = (mode: string, asset: string, kind: Kind, price: number | string) => `${kind === 'alarm' ? '' : mode}|${asset}|${kind}|${price}`;

/**
 * The keys of the frames of the levels that a near notification names. Older ones named only their id:
 * near:<account>:<position id | order:<id> | waiting:<id>>:<level>:<price>.
 */
export function noticeFrameKeys(mode: string, e: Pick<CorporateEvent, 'id' | 'symbol' | 'of' | 'levels'>): string[] {
  let levels = e.levels;
  if (!levels) {
    const [name, price] = e.id.split(':').slice(-2);
    const kind = e.of?.kind === 'order' ? 'trigger' : e.of?.kind === 'waiting' ? 'auto' : name === 'stopLoss' || name === 'takeProfit' ? name : undefined;
    levels = kind && Number(price) > 0 ? [{ kind, price: Number(price) }] : [];
  }
  return [...new Set(levels.map((l) => frameKey(mode, assetOf(e.symbol), l.kind, l.price)))];
}

/** eToro's trading day, which begins at 17:00 in New York: as tradingDay() of the service */
export function etoroDay(now: number): number {
  const { day, minutes } = newYork(now);
  return dayNumber(day) + (minutes >= 17 * 60 ? 1 : 0);
}

/** Between the others' numbers, which are saved in browsers */
export const THIS_WEEK = 0.5;
/** How urgent each level is now, whatever the watchlist or the chart shows */
export function urgencies(account: Account, mode: string, alarms: Alarms): Map<string, number> {
  const found = new Map<string, number>();
  for (const week of [true, false]) {
    for (const [asset, all] of levelsByAsset(account, week, alarms)) {
      for (const own of all) {
        for (const each of KINDS) {
          const level = own[each];
          if (!level) continue;
          const key = frameKey(mode, asset, each, idOf(level));
          const urgency = week && !level.today ? (isThick(level) ? THIS_WEEK : 0) : isThick(level) ? 2 : 1;
          found.set(key, Math.max(urgency, found.get(key) ?? 0));
        }
      }
    }
  }
  return found;
}

/** Days after which a hidden frame of a level that is gone is forgotten (it may only not be loaded yet before that) */
const FORGET_DAYS = 30;
/**
 * A hidden frame stays hidden for that level (the user's wish, 2026-12-19, as for notifications: before, it came back once it
 * became thicker or on a later day): a moved level is another key, so its frame shows. Only hidden levels that are gone for
 * FORGET_DAYS are dropped. The same object if nothing changes.
 */
export function settled(hidden: Hidden, now: ReadonlyMap<string, number>, day: number): Hidden {
  let next = hidden;
  for (const [key, was] of Object.entries(hidden)) {
    if (now.has(key) || day - was.day < FORGET_DAYS) continue;
    if (next === hidden) next = { ...hidden };
    delete next[key];
  }
  return next;
}

/** What the cells need: whose are hidden, which ticker is open, and what a click does */
export interface Frames { mode: string; hidden: Hidden; current: string | null; onHide: (keys: string[], hide: boolean) => void }

/**
 * A cell's frame and hint. shown = the levels that have a frame, level = what a group's row says (also while all are hidden).
 * toggle = a click in the frame: only while the ticker is open. It hides that one with those that would be drawn the same or only
 * thinner, as otherwise nothing seems to happen (several stops are all red), and once none is left shows all again.
 */
export function frameView(all: Near[], asset: string, week: boolean, { mode, hidden, current, onHide }: Frames) {
  const keyOf = (kind: Kind, id: number | string) => frameKey(mode, asset, kind, id);
  const isHidden = (kind: Kind, id: number | string) => Object.hasOwn(hidden, keyOf(kind, id));
  const each = eachLevel(all);
  const left = each.filter((own) => {
    const [kind] = byPriority(own);
    return !isHidden(kind, idOf(own[kind]!));
  });
  const shown = likeliest(left);
  const [top] = byPriority(shown);
  const keysOf = (list: Near[]) => list.map((own) => { const [kind] = byPriority(own); return keyOf(kind, idOf(own[kind]!)); });
  const lookOf = (near: Near) => { const [kind] = byPriority(near); return `${CLASSES[kind]}${week && !near[kind]!.today}`; };
  const alike = top ? left.filter((own) => lookOf(own) === lookOf(shown)) : [];
  const toggle = !each.length || current === null || assetOf(current) !== asset ? undefined : () => {
    if (top) onHide(keysOf(alike), true);
    else onHide(keysOf(each), false);
  };
  const click = !toggle ? '' : top ? (left.length > alike.length ? 'Click to hide this frame: the next one shows then.' : 'Click to hide this frame.') : 'Click to show the frames again.';
  return {
    shown, level: top ? shown : likeliest(each), toggle,
    hint: [nearHint(each, week, isHidden), click].filter(Boolean).join('\n'),
  };
}
