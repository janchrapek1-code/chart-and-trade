import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, PrimitivePaneViewZOrder, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';

/** from, to = the bars in view, a little beyond both edges */
export interface Surface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  from: number;
  to: number;
  /** Of a bar, or a place between two */
  x: (bar: number) => number | null;
  y: (value: number) => number | null;
}

/** Draws in the pane and on the scale of the series it is attached to */
export class Painter implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate = () => {};
  private views: IPrimitivePaneView[];

  /** bottom = under the grid, normal = with the series, top = over them */
  constructor(zOrder: PrimitivePaneViewZOrder, paint: (surface: Surface) => void) {
    this.views = [{
      zOrder: () => zOrder,
      renderer: () => ({
        draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const [chart, series] = [this.chart, this.series];
          const range = chart?.timeScale().getVisibleLogicalRange();
          if (!chart || !series || !range) return;
          const at = (bar: number) => chart.timeScale().logicalToCoordinate(bar as Logical);
          context.save();
          paint({
            ctx: context, width: mediaSize.width, height: mediaSize.height, from: Math.floor(range.from) - 1, to: Math.ceil(range.to) + 1,
            // The library only converts whole bar numbers
            x: (bar) => {
              const whole = Math.floor(bar);
              const left = at(whole);
              if (left === null || whole === bar) return left;
              const right = at(whole + 1);
              return right === null ? null : left + (right - left) * (bar - whole);
            },
            y: (value) => series.priceToCoordinate(value),
          });
          context.restore();
        }),
      }),
    }];
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<SeriesType>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.series = null; this.requestUpdate = () => {}; }
  paneViews() { return this.views; }
  refresh() { this.requestUpdate(); }
}

/** A whole band of bars, at least 2 px wide */
export function band({ ctx, height, x }: Surface, from: number, to: number, color: string) {
  const [left, right] = [x(from - 0.5), x(to + 0.5)];
  if (left === null || right === null) return;
  ctx.fillStyle = color;
  ctx.fillRect(left, 0, Math.max(2, right - left), height);
}

/** A name with its value. room = the widest value it has, so that nothing moves with the mouse. */
export interface Shown { name: string; text: string; room: string }

const PAD = 8;
const LINE = 16;
/** TradingView's logo in the bottom left corner of the lowest pane: how far it reaches from the left and from the bottom */
const LOGO = { width: 45, height: 30 };
/** Values in the corner of a pane, each in a place of its own. right = room for the buttons there. lowest = the pane has the logo. */
export function writeValues({ ctx, width, height }: Surface, values: Shown[], colors: { name: string; text: string; halo: string }, right: number, lowest: boolean) {
  ctx.font = '12px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.shadowColor = colors.halo;
  ctx.shadowBlur = 3;
  // A line that reaches down to the logo begins beside it
  const begin = (line: number) => (lowest && line + 6 > height - LOGO.height ? LOGO.width + PAD : PAD);
  let y = 6 + LINE / 2;
  let x = begin(y);
  for (const { name, text, room } of values) {
    const named = name ? ctx.measureText(name).width + 4 : 0;
    // Digits are equally wide
    const valued = ctx.measureText(room.replace(/[\d-]/g, '0')).width;
    if (x > begin(y) && x + named + valued > width - right) {
      y += LINE;
      x = begin(y);
    }
    ctx.fillStyle = colors.name;
    // A sentence that is too long alone is narrower rather than under the buttons
    if (name) ctx.fillText(name, x, y, text ? undefined : Math.max(40, width - right - x));
    ctx.fillStyle = colors.text;
    ctx.fillText(text, x + named, y);
    x += named + valued + 12;
  }
}
