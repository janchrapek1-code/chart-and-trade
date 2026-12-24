import type {
  IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, Logical, SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { barsMoved, barsResized, buildMeasure, buildShape, hitShape, symmetrical, type Measure, type Weights } from '@/shared/drawings';
import { averagePace, indexToTime, timeToIndex, type Ahead, type Pace } from '@/shared/geometry';
import type { Candle, LineStyle, Point, Shape } from '@/shared/types';
import { CHART_COLORS, readableOnLight, resolveColor, textOn, type Theme } from './theme';

export interface LayerItem extends Shape {
  key: string;
  /** A price of an order, position or alarm: starts where that was created, but not beyond the newest bar, and moves only up and down */
  level?: boolean;
  /** Text in a coloured box at the right end of a level */
  label?: string;
  /** The label just after where the line starts, away from the labels at the right end */
  labelAtStart?: boolean;
  /** Show the price on the price axis (horizontal lines only) */
  axis?: boolean;
  draggable: boolean;
  /** Doesn't count for the automatic scale: it's only there while the mouse is on something */
  noScale?: boolean;
  /** Details shown while the mouse is over it: the first line is the title */
  tip?: string[];
  /** A deleted line shown faintly while its group's *Restore* is on: a click brings it back */
  ghost?: boolean;
}
export const ghostOf = (i: LayerItem): LayerItem => ({
  ...i, ghost: true, draggable: false, noScale: true, axis: false,
  style: { ...i.style, opacity: i.style.opacity * 0.45 }, tip: [...(i.tip ?? [i.label ?? 'Deleted line']), 'Click to restore it'],
});
/** handle = index of the grabbed point, or -1 for the whole shape */
export interface Hit { item: LayerItem; handle: number }

export const dash = (line: LineStyle, width: number) => (line === 'dashed' ? [6 + width * 2, 4 + width] : line === 'dotted' ? [width, 2 + width] : []);

/** Draws shapes and order lines on the price chart, and finds what is under the mouse. */
export class DrawingLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Candlestick'> | null = null;
  private requestUpdate = () => {};
  private items: LayerItem[] = [];
  private selected: string | null = null;
  private preview: Shape | null = null;
  private measure: Measure | null = null;
  private candles: Candle[] = [];
  private weights: Weights | null = null;
  private times: number[] = [];
  private step = 60;
  private pace: Pace = 60;
  private size = { width: 0, height: 0 };
  private theme: Theme = 'dark';
  /** Left and right end of each label on the screen, and its height */
  private labels = new Map<string, [number, number, number]>();
  /** Where each label goes this time, moved sideways where it would cover another (the user's wish, 2026-12-19) */
  private placed = new Map<string, [number, number]>();
  /** Where the text on a horizontal line is anchored (by its own alignment), where it was moved along it to cover no other text or label, and above or below it if none was free */
  private textPlaced = new Map<string, { left: number; side?: 'above' | 'below' }>();
  /** Labels and texts on lines left out, as there was no free place for them: those farthest from the price (the user's wish, 2026-12-19) */
  private hiddenLabels = new Set<string>();
  private hiddenTexts = new Set<string>();
  /** Where the labels and texts on lines are this time, by their line: other lines leave a gap there (the user's wish, 2026-12-19: crossing lines made the P/L texts unreadable) */
  private boxes: { key: string; left: number; right: number; y: number; h: number }[] = [];
  private axis: ISeriesPrimitiveAxisView[] = [];
  /** Lines and fills go behind the bars; texts, labels and handles in front, so they can be read and grabbed */
  private back: IPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        this.size = { width: mediaSize.width, height: mediaSize.height };
        this.placeLabels(context);
        for (const item of this.items) this.drawShape(context, item, item.key === this.selected, item, 'back');
      }),
    }),
  };
  private front: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        this.size = { width: mediaSize.width, height: mediaSize.height };
        this.placeLabels(context);
        for (const item of this.items) this.drawShape(context, item, item.key === this.selected, item, 'front');
        // The shape being drawn stays in front
        for (const shape of [this.preview, this.measure]) if (shape) this.drawShape(context, shape, false, undefined, 'all');
      }),
    }),
  };

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.series = null; this.requestUpdate = () => {}; }
  paneViews() { return [this.front]; }
  /**
   * The part behind the bars, for a series that is behind all others. The library draws a view that wants to be at the bottom
   * below the grid; a normal one of the rearmost series is above the grid, and below the bars and indicators.
   */
  behind(): ISeriesPrimitive<Time> { return { paneViews: () => [this.back] }; }
  priceAxisViews() { return this.axis; }

  setItems(items: LayerItem[], selected: string | null) {
    this.items = items;
    this.selected = selected;
    this.axis = items.filter((i) => (i.type === 'hline' || i.type === 'hray' || i.type === 'target') && i.axis).map((i) => ({
      coordinate: () => this.y(i.points[0].price) ?? -100,
      text: () => this.format(i.points[0].price),
      textColor: () => textOn(resolveColor(i.style.color, this.theme)),
      backColor: () => resolveColor(i.style.color, this.theme),
    }));
    this.requestUpdate();
  }
  setTheme(theme: Theme) { this.theme = theme; this.requestUpdate(); }
  setPreview(shape: Shape | null) { this.preview = shape; this.requestUpdate(); }
  setMeasure(measure: Measure | null) { this.measure = measure; this.requestUpdate(); }
  setWeights(weights: Weights | null) { this.weights = weights; this.requestUpdate(); }
  /** ahead = the date label's calendar after the newest bar, so that drawings there stand at the label's dates */
  setCandles(candles: Candle[], step: number, ahead?: Ahead) {
    this.candles = candles;
    this.times = candles.map((c) => c.time);
    this.step = step;
    this.pace = { average: averagePace(this.times, step), ahead };
    this.requestUpdate();
  }

  private x(time: number) {
    // The library only converts whole bar numbers (it answers 0 for 12.5), so interpolate between neighbours
    const index = timeToIndex(this.times, time, this.step, this.pace);
    const whole = Math.floor(index);
    const left = this.chart?.timeScale().logicalToCoordinate(whole as Logical) ?? null;
    const right = this.chart?.timeScale().logicalToCoordinate((whole + 1) as Logical) ?? null;
    return left === null || right === null ? null : left + (right - left) * (index - whole);
  }
  private y(price: number) { return this.series?.priceToCoordinate(price) ?? null; }
  private format(price: number) { return this.series?.priceFormatter().format(price) ?? ''; }

  private build(shape: (Shape & { level?: boolean }) | Measure, textEnd?: number, textLeft?: { left: number; side?: 'above' | 'below' }) {
    if (!this.times.length) return null;
    const view = {
      x: (t: number) => this.x(t), y: (p: number) => this.y(p), format: (p: number) => this.format(p),
      ...this.size, candles: this.candles, weights: this.weights, times: this.times, step: this.step, pace: this.pace, textEnd, textLeft,
    };
    if (shape.type === 'measure') return buildMeasure(shape, view);
    const newest = this.times[this.times.length - 1];
    const placed = shape.level ? { ...shape, points: [{ ...shape.points[0], time: Math.min(shape.points[0].time, newest) }] } : shape;
    // No preview of a deleted ray whose start is out of view (the user's wish, 2026-12-21)
    if ((shape as LayerItem).ghost && (shape.type === 'hray' || shape.type === 'ray')) {
      const [x, y] = [this.x(placed.points[0].time), this.y(placed.points[0].price)];
      if (x === null || y === null || x < 0 || x > this.size.width || y < 0 || y > this.size.height) return null;
    }
    const built = buildShape(placed, view);
    // A level is dragged as a whole, so its start has no handle, only the circle that shows it is selected (the user's wish, 2026-12-19)
    return built && shape.level ? { ...built, handles: [], mark: built.handles[0] } : built;
  }

  toPoint(x: number, y: number): Point | null {
    const index = this.chart?.timeScale().coordinateToLogical(x) ?? null;
    const price = this.series?.coordinateToPrice(y) ?? null;
    return index === null || price === null || !this.times.length ? null : { time: indexToTime(this.times, index, this.step, this.pace), price };
  }
  toScreen(p: Point): [number, number] | null {
    const [x, y] = [this.x(p.time), this.y(p.price)];
    return x === null || y === null ? null : [x, y];
  }
  /** The same point, a number of bars later */
  later(p: Point, bars: number): Point {
    return { ...p, time: indexToTime(this.times, timeToIndex(this.times, p.time, this.step, this.pace) + bars, this.step, this.pace) };
  }

  private inBars = (p: Point) => ({ x: timeToIndex(this.times, p.time, this.step, this.pace), price: p.price });
  private inTime = (p: { x: number; price: number }): Point => ({ time: indexToTime(this.times, p.x, this.step, this.pace), price: p.price });
  /** A triangle's three points from two: the third is as high as the first, on the other side of the second */
  triangle([a, tip]: Point[]): Point[] { return [a, tip, this.inTime(symmetrical([this.inBars(a), this.inBars(tip), this.inBars(tip)], 0)[2])]; }
  /** Keeps a triangle symmetrical after one of its points was moved */
  symmetrical(points: Point[], moved: number): Point[] {
    const next = symmetrical(points.map(this.inBars), moved);
    return points.map((p, i) => (i === moved ? p : this.inTime(next[i])));
  }

  /** Where `points` end up when dragged from one mouse position to another. */
  move(points: Point[], handle: number, from: Point, to: Point, shape?: Shape): Point[] {
    const shift = timeToIndex(this.times, to.time, this.step, this.pace) - timeToIndex(this.times, from.time, this.step, this.pace);
    // A bars pattern is resized by the corners of its frame and keeps its scale when moved
    if (shape?.type === 'bars' && shape.points.length === 2) {
      const moved = { ...shape, points };
      return handle >= 0 ? barsResized(moved, handle, to) : barsMoved(moved, to.price - from.price, [this.later(points[0], shift).time, this.later(points[1], shift).time]);
    }
    return points.map((p, i) => {
      if (handle >= 0) return i === handle ? to : p;
      return { time: this.later(p, shift).time, price: p.price + to.price - from.price };
    });
  }

  itemAt(x: number, y: number): Hit | null {
    for (const item of [...this.items].reverse()) {
      const built = this.build(item);
      const [left, right, at] = (item.label && this.labels.get(item.key)) || [0, -1, -100];
      const onLabel = x >= left && x <= right && Math.abs(y - at) <= 10;
      const handle = onLabel ? -1 : built ? hitShape(built, x, y) : null;
      if (handle !== null) return { item, handle };
    }
    return null;
  }

  /** Where the label of a line goes: its left and right end on the screen */
  private labelBox(ctx: CanvasRenderingContext2D, shape: Shape | Measure, item: LayerItem): [number, number] {
    ctx.save();
    ctx.font = '12px system-ui, sans-serif';
    const w = ctx.measureText(item.label!).width + 12;
    ctx.restore();
    // At the right end, or in front of a line that is too short to be seen behind it
    const start = this.x(Math.min(shape.points[0].time, this.times[this.times.length - 1])) ?? 0;
    const end = this.size.width - 8;
    const right = item.labelAtStart ? Math.min(end, Math.max(start, 0) + 8 + w) : end - start > w + 50 ? end : Math.max(w, start - 3);
    return [right - w, right];
  }

  /** The label's height on the screen: on a sloped line where the line is at the label's left end, or at its start */
  private labelY(shape: Shape | Measure, left: number): number | null {
    const y = this.y(shape.points[0].price);
    if (y === null || shape.points.length < 2) return y;
    const [a, b] = [this.toScreen(shape.points[0]), this.toScreen(shape.points[1])];
    return a && b && b[0] !== a[0] ? a[1] + ((b[1] - a[1]) * Math.max(0, left - a[0])) / (b[0] - a[0]) : y;
  }

  /**
   * Labels that would cover each other move sideways, to the nearest place where they cover none. Those nearest to the price
   * are placed first (the selected one before all), and one that finds no free place within the chart isn't shown (the user's
   * wish, 2026-12-19: before, it went where it covered least, and the P/L texts of MSTR's stops still lay on each other).
   */
  private placeLabels(ctx: CanvasRenderingContext2D) {
    this.placed.clear();
    this.textPlaced.clear();
    this.hiddenLabels.clear();
    this.hiddenTexts.clear();
    this.boxes = [];
    if (!this.times.length) return;
    /** Left, right, middle height and height of what is placed already */
    const taken: [number, number, number, number][] = [];
    const claim = (key: string, box: [number, number, number, number]) => {
      taken.push(box);
      this.boxes.push({ key, left: box[0], right: box[1], y: box[2], h: box[3] });
    };
    const GAP = 4;
    /** The nearest place from `left0` between min and max where it covers nothing, else where it covers least */
    const place = (left0: number, w: number, h: number, min: number, max: number, yAt: (left: number) => number | null, keep = true) => {
      const clamp = (x: number) => Math.min(Math.max(min, max), Math.max(min, x));
      const meets = (left: number, y: number, [l, r, at, th]: (typeof taken)[number]) => Math.abs(at - y) < (h + th) / 2 && left < r + GAP && left + w > l - GAP;
      const covered = (left: number) => {
        const y = yAt(left);
        return y === null ? 0 : taken.reduce((sum, t) => sum + (meets(left, y, t) ? Math.min(left + w, t[1] + GAP) - Math.max(left, t[0] - GAP) : 0), 0);
      };
      // Beside each one that a place meets, and beside those that those places meet
      const tried = new Set<number>();
      let next = [clamp(left0)];
      for (let round = 0; round < 8 && next.length; round++) {
        const found: number[] = [];
        for (const left of next) {
          if (tried.has(left)) continue;
          tried.add(left);
          const y = yAt(left);
          if (y === null) continue;
          for (const t of taken) if (meets(left, y, t)) found.push(clamp(t[0] - GAP - w), clamp(t[1] + GAP));
        }
        next = found;
      }
      let best = clamp(left0);
      let score = [covered(best), Math.abs(best - left0)];
      for (const left of tried) {
        const s = [covered(left), Math.abs(left - left0)];
        if (s[0] < score[0] || (s[0] === score[0] && s[1] < score[1])) [best, score] = [left, s];
      }
      // None of those free: every few pixels of the room, as a gap can lie beyond the next ones
      if (score[0] > 0) {
        for (let left = Math.max(min, Math.min(min, max)); left <= Math.max(min, max); left += 3) {
          const s = [covered(left), Math.abs(left - left0)];
          if (s[0] < score[0] || (s[0] === score[0] && s[1] < score[1])) [best, score] = [left, s];
        }
      }
      const y = yAt(best);
      if (keep && y !== null) taken.push([best, best + w, y, h]);
      return { best, covered: score[0] };
    };
    const data = this.series?.data() ?? [];
    const last = data[data.length - 1] as { close?: number; value?: number } | undefined;
    const now = last ? this.y(last.close ?? last.value ?? NaN) : null;
    const away = (item: LayerItem) => {
      if (item.key === this.selected) return -1;
      const y = item.points.length ? this.y(item.points[0].price) : null;
      return now === null || y === null ? Infinity : Math.abs(y - now);
    };
    // The front-most first where they are as far away
    const order = [...this.items].reverse().map((item) => ({ item, away: away(item) })).sort((a, b) => a.away - b.away);
    for (const { item } of order) {
      const must = item.key === this.selected;
      let labelBox: [number, number] | null = null;
      if (item.label) {
        const [left0, right0] = this.labelBox(ctx, item, item);
        const w = right0 - left0;
        const { best, covered } = place(left0, w, 20, 0, this.size.width - w, (left) => this.labelY(item, left), false);
        const y = this.labelY(item, best);
        if (covered > 0 && !must) {
          this.hiddenLabels.add(item.key);
        } else {
          labelBox = [best, best + w];
          this.placed.set(item.key, labelBox);
          if (y !== null) claim(item.key, [best, best + w, y, 20]);
        }
      }
      // The text on a horizontal line moves along it (the user's wish, 2026-12-19: P/L texts of stop losses covered each other)
      if (!item.text || !['hline', 'hray', 'target'].includes(item.type)) continue;
      const own = labelBox && this.labelBox(ctx, item, item);
      const built = this.build(item, labelBox && own && !item.labelAtStart && own[1] === this.size.width - 8 ? labelBox[0] - 4 : undefined);
      const t = built?.parts.find((p): p is Extract<typeof p, { kind: 'text' }> => p.kind === 'text' && p.text === item.text);
      if (!t) continue;
      ctx.save();
      ctx.font = `${t.size}px system-ui, sans-serif`;
      const w = ctx.measureText(t.text).width;
      ctx.restore();
      const left0 = t.align === 'left' ? t.at[0] : t.align === 'right' ? t.at[0] - w : t.at[0] - w / 2;
      const start = item.type === 'hline' ? 0 : Math.max(0, this.x(item.points[0].time) ?? 0);
      const end = labelBox && !item.labelAtStart && labelBox[1] >= this.size.width - 8 ? labelBox[0] - 4 : this.size.width;
      const y = t.at[1] + (t.base === 'bottom' ? -t.size / 2 : t.base === 'top' ? t.size / 2 : 0);
      const [min, max, h] = [start + 8, end - 8 - w, t.size + 4];
      const on = place(left0, w, h, min, max, () => y, false);
      // No free place on the line: just above or below it, if one is free there
      const offset = t.size / 2 + 3;
      const sides = on.covered > 0 && t.base === 'middle'
        ? (['above', 'below'] as const).map((side) => ({ side, ...place(left0, w, h, min, max, () => y + (side === 'above' ? -offset : offset), false) })).filter((s) => s.covered < on.covered)
        : [];
      const pick = sides.sort((a, b) => a.covered - b.covered)[0];
      const best = pick ? pick.best : on.best;
      if ((pick ? pick.covered : on.covered) > 0 && !must) {
        this.hiddenTexts.add(item.key);
        continue;
      }
      const atY = pick ? y + (pick.side === 'above' ? -offset : offset) : y;
      claim(item.key, [best, best + w, atY, h]);
      if (pick || Math.abs(best - left0) > 0.5) this.textPlaced.set(item.key, { left: best + (t.align === 'left' ? 0 : t.align === 'right' ? w : w / 2), side: pick?.side });
    }
  }

  private drawShape(ctx: CanvasRenderingContext2D, shape: Shape | Measure, active: boolean, item: LayerItem | undefined, part: 'back' | 'front' | 'all') {
    const label = item?.label;
    const own = label && this.times.length && !this.hiddenLabels.has(item!.key) ? this.labelBox(ctx, shape, item!) : null;
    if (label && !own) this.labels.delete(item!.key);
    const hideText = !!item && this.hiddenTexts.has(item.key);
    const box = own && (this.placed.get(item!.key) ?? own);
    // Text on a line stays clear of a label at its right end
    const built = this.build(shape, box && own && !item!.labelAtStart && own[1] === this.size.width - 8 ? box[0] - 4 : undefined, item && this.textPlaced.get(item.key));
    if (!built) return;
    const back = part !== 'front';
    const front = part !== 'back';
    const { style } = shape;
    const colors = CHART_COLORS[this.theme];
    const paint = (c: string) => resolveColor(c, this.theme);
    ctx.save();
    ctx.lineJoin = 'round';
    for (const p of active && built.active ? [...built.parts, ...built.active] : built.parts) {
      if (p.kind === 'text') {
        if (!front || (hideText && p.text === item!.text)) continue;
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.font = `${p.size}px system-ui, sans-serif`;
        ctx.textAlign = p.align;
        ctx.textBaseline = p.base;
        ctx.translate(p.at[0], p.at[1]);
        if (p.angle) ctx.rotate(p.angle);
        if (p.box) {
          const w = ctx.measureText(p.text).width + 12;
          const h = p.size + 8;
          ctx.fillStyle = colors.box;
          ctx.fillRect(-w / 2, p.base === 'bottom' ? -h + 4 : -4, w, h);
        }
        ctx.fillStyle = p.readable && this.theme === 'light' ? readableOnLight(paint(p.color)) : paint(p.color);
        if (p.base === 'middle' && /\p{Extended_Pictographic}/u.test(p.text)) {
          // Browsers put colour emoji off the middle (Firefox lower): centred by the glyph's own box, so a rung alarm's bell is on its line
          ctx.textBaseline = 'alphabetic';
          const m = ctx.measureText(p.text);
          ctx.fillText(p.text, 0, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
        } else ctx.fillText(p.text, 0, 0);
        ctx.restore();
        continue;
      }
      if (p.kind === 'note') {
        if (front) this.drawNote(ctx, p.at, p.lines, p.above, paint(p.color));
        continue;
      }
      if (p.at.length < 2 || !back) continue;
      ctx.beginPath();
      p.at.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (p.kind === 'fill') {
        ctx.globalAlpha = style.fillOpacity / 100;
        ctx.fillStyle = paint(p.color ?? style.fill);
        ctx.fill();
        continue;
      }
      const width = p.width ?? style.width;
      ctx.globalAlpha = (p.alpha ?? 1) * (style.opacity / 100);
      ctx.strokeStyle = paint(p.color ?? style.color);
      ctx.lineWidth = width + (active ? 0.5 : 0);
      ctx.setLineDash(dash(p.line ?? style.line, width));
      // Not through the labels and texts of other lines
      const others = item ? this.boxes.filter((b) => b.key !== item.key) : [];
      if (others.length) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-10, -10, this.size.width + 20, this.size.height + 20);
        for (const b of others) ctx.rect(b.left - 2, b.y - b.h / 2, b.right - b.left + 4, b.h);
        ctx.clip('evenodd');
        ctx.beginPath();
        p.at.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (p.arrow) this.drawArrow(ctx, p.at, width);
    }
    ctx.globalAlpha = 1;
    if (active && front) {
      for (const [x, y] of built.mark ? [...built.handles, built.mark] : built.handles) {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 2 * Math.PI);
        ctx.fillStyle = colors.background;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#5b9dff';
        ctx.stroke();
      }
    }
    const y: number | null = label && front && box ? this.labelY(shape, box[0]) : null;
    if (label && box && y !== null) {
      ctx.font = '12px system-ui, sans-serif';
      const [left, right] = box;
      const w = right - left;
      this.labels.set(item!.key, [right - w, right, y]);
      // A deleted line's label is as faint as its line
      if (item!.ghost) ctx.globalAlpha = 0.45;
      ctx.fillStyle = paint(style.color);
      ctx.fillRect(right - w, y - 10, w, 20);
      ctx.fillStyle = textOn(paint(style.color));
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, right - w + 6, y);
    }
    ctx.restore();
  }

  /** Kept within the chart */
  private drawNote(ctx: CanvasRenderingContext2D, [x, y]: [number, number], lines: string[], above: boolean, color: string) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.font = '12px system-ui, sans-serif';
    const [w, h] = [Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16, lines.length * 16 + 8];
    const left = Math.max(2, Math.min(x - w / 2, this.size.width - w - 2));
    const top = Math.max(2, Math.min(above ? y - h : y, this.size.height - h - 2));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 4);
    ctx.fill();
    ctx.fillStyle = textOn(color);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, left + w / 2, top + 12 + i * 16));
    ctx.restore();
  }

  private drawArrow(ctx: CanvasRenderingContext2D, at: [number, number][], width: number) {
    const [x, y] = at[at.length - 1];
    const before = [...at].reverse().find(([bx, by]) => Math.hypot(bx - x, by - y) > 1);
    if (!before) return;
    const angle = Math.atan2(y - before[1], x - before[0]);
    const size = 6 + width * 2;
    ctx.beginPath();
    for (const turn of [-0.45, 0.45]) {
      ctx.moveTo(x, y);
      ctx.lineTo(x - size * Math.cos(angle + turn), y - size * Math.sin(angle + turn));
    }
    ctx.stroke();
  }
}
