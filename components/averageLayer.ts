import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';

/** The average from bar `start` on */
export interface Projection { start: number; values: number[]; color: string; width: number }
/** Both averages at the bar before `index` and at `index`; projected = on the projection (expected), drawn at half opacity */
export interface CrossDot { index: number; color: string; radius: number; fast: [number, number]; slow: [number, number]; projected?: boolean }

/** Draws how the moving averages go on, and dots where they crossed. */
export class AverageLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Candlestick'> | null = null;
  private requestUpdate = () => {};
  private projections: Projection[] = [];
  private dots: CrossDot[] = [];
  private view: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        this.projections.forEach((p) => this.drawProjection(context, p));
        this.dots.forEach((d) => this.drawDot(context, d, mediaSize.width));
        context.restore();
      }),
    }),
  };

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.series = null; this.requestUpdate = () => {}; }
  paneViews() { return [this.view]; }

  set(projections: Projection[], dots: CrossDot[]) {
    this.projections = projections;
    this.dots = dots;
    this.requestUpdate();
  }

  private x(index: number) { return this.chart?.timeScale().logicalToCoordinate(index as Logical) ?? null; }
  private y(price: number) { return this.series?.priceToCoordinate(price) ?? null; }

  private drawProjection(ctx: CanvasRenderingContext2D, { start, values, color, width }: Projection) {
    ctx.beginPath();
    values.forEach((value, i) => {
      const [x, y] = [this.x(start + i), this.y(value)];
      if (x !== null && y !== null) ctx.lineTo(x, y);
    });
    // Round ends on dashes without a length are dots
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([0, width + 3]);
    ctx.lineWidth = width + 0.5;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawDot(ctx: CanvasRenderingContext2D, { index, color, radius, fast, slow, projected }: CrossDot, width: number) {
    const [left, right] = [this.x(index - 1), this.x(index)];
    if (left === null || right === null || right < -radius || left > width + radius) return;
    const [f0, f1, s0, s1] = [fast[0], fast[1], slow[0], slow[1]].map((v) => this.y(v));
    if (f0 === null || f1 === null || s0 === null || s1 === null) return;
    const before = f0 - s0;
    const turn = before - (f1 - s1);
    // Measured on the screen, so it also fits a logarithmic scale
    const part = turn ? Math.min(1, Math.max(0, before / turn)) : 0;
    ctx.beginPath();
    ctx.arc(left + (right - left) * part, f0 + (f1 - f0) * part, radius, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.globalAlpha = projected ? 0.5 : 1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}
