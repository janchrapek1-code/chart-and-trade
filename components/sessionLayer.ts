import type { IChartApi, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';
/** Bar places: −0.5 = the left edge of the first bar */
interface Shade { kind: string; from: number; to: number; half?: 'upper' | 'lower' }

/** Colours the background outside regular hours, as TradingView does, and periods of economic charts */
export class SessionLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private requestUpdate = () => {};
  private parts: Shade[] = [];
  private colors: Record<string, string> = {};
  private view: IPrimitivePaneView = {
    // Under the grid, like the background itself
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (target) => target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio }) => {
        const scale = this.chart?.timeScale();
        const origin = scale?.logicalToCoordinate(0 as Logical);
        if (!scale || origin === null || origin === undefined || !this.parts.length) return;
        // The library takes only whole bars
        const width = scale.logicalToCoordinate(1 as Logical)! - origin;
        // Whole pixels, so that neighbours leave no seam
        const x = (at: number) => Math.round((origin + at * width) * horizontalPixelRatio);
        for (const p of this.parts) {
          const [left, right] = [Math.max(0, x(p.from)), Math.min(bitmapSize.width, x(p.to))];
          if (right <= left) continue;
          context.fillStyle = this.colors[p.kind] ?? 'transparent';
          const middle = Math.round(bitmapSize.height / 2);
          const [top, bottom] = p.half === 'upper' ? [0, middle] : p.half === 'lower' ? [middle, bitmapSize.height] : [0, bitmapSize.height];
          context.fillRect(left, top, right - left, bottom - top);
        }
      }),
    }),
  };

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.requestUpdate = () => {}; }
  paneViews() { return [this.view]; }

  set(parts: Shade[], colors: Record<string, string>) {
    this.parts = parts;
    this.colors = colors;
    this.requestUpdate();
  }
}
