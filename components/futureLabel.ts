import type { IChartApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, Logical, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { textOn } from './theme';

/** The date label under the crosshair after the newest bar, where the library has none */
export class FutureLabel implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private requestUpdate = () => {};
  private shown: { logical: number; text: string; color: string } | null = null;
  private views: ISeriesPrimitiveAxisView[] = [{
    coordinate: () => (this.shown && this.chart?.timeScale().logicalToCoordinate(this.shown.logical as Logical)) ?? -1000,
    text: () => this.shown?.text ?? '',
    textColor: () => (this.shown ? textOn(this.shown.color) : 'white'),
    backColor: () => this.shown?.color ?? 'transparent',
    visible: () => this.shown !== null,
  }];

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.requestUpdate = () => {}; }
  timeAxisViews() { return this.views; }

  set(shown: { logical: number; text: string; color: string } | null) {
    if (shown?.logical === this.shown?.logical && shown?.text === this.shown?.text && shown?.color === this.shown?.color) return;
    this.shown = shown;
    this.requestUpdate();
  }
}
